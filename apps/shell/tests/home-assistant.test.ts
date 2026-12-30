import { describe, expect, it, vi } from 'vitest'
import { buildCapabilityIndex } from '../src/renderer/src/home-prompt'
import {
  createHomeAssistantSkill,
  LIST_SKILLS_TOOL,
  LOAD_SKILL_TOOL,
  READ_LOCAL_FILE_TOOL,
  SEARCH_FILES_TOOL,
  UPDATE_PLAN_TOOL,
  REMEMBER_MEMORY_TOOL,
  RECALL_MEMORY_TOOL,
  FORGET_MEMORY_TOOL,
  WRITE_FILE_TOOL,
  EDIT_FILE_TOOL,
  COPY_FILE_TOOL,
  READ_SKILL_RESOURCE_TOOL,
  VIEW_DOCUMENT_TOOL,
  TRANSCRIBE_AUDIO_TOOL,
  ASK_USER_TOOL,
  RUN_JS_TOOL,
  RUN_LOCAL_COMMAND_TOOL,
  CREATE_REMINDER_TOOL,
  LIST_REMINDERS_TOOL,
  CANCEL_REMINDER_TOOL,
  INSTALL_DSH_PLUGIN_TOOL,
  LIST_DSH_PLUGINS_TOOL,
  UNINSTALL_DSH_PLUGIN_TOOL,
  type HomeAssistantDeps,
} from '../src/renderer/src/home-assistant'

const idleKb = { sources: 0, documents: 0, chunks: 0, embedded: 0, pending: 0, failed: 0, embeddingState: 'idle' as const }
const readyKb = { sources: 2, documents: 5, chunks: 40, embedded: 40, pending: 0, failed: 0, embeddingState: 'ready' as const }

function deps(over: Partial<HomeAssistantDeps> = {}): HomeAssistantDeps {
  return {
    kbSummary: () => readyKb,
    webAvailable: () => true,
    skills: () => [{ name: 'report-writer', description: 'Write a report from sources' }],
    searchFiles: vi.fn(async () => ({ hits: [{ name: 'note.md', path: '/home/note.md', snippet: 'quarterly plan' }], total: 3 })),
    readFile: vi.fn(async () => ({ ok: true, name: 'note.md', text: 'hello', totalChars: 20, offset: 0 })),
    loadSkill: vi.fn(async () => 'skill body'),
    readSkillResource: vi.fn(async () => ({ ok: true, path: 'references/guide.md', text: 'guide text', totalChars: 10, offset: 0 })),
    rememberMemory: vi.fn(async (content: string) => ({ ok: true, entry: { id: 'mem-1', content } })),
    recallMemory: vi.fn(async () => [{ id: 'mem-1', content: 'Prefers concise answers', createdAt: '', updatedAt: '' }]),
    forgetMemory: vi.fn(async () => ({ ok: true })),
    writeFile: vi.fn(async (request: { name: string }) => ({ ok: true, path: `/out/${request.name}`, name: request.name })),
    editFile: vi.fn(async (request: { path: string }) => ({ ok: true, path: request.path, name: 'note.md' })),
    copyFile: vi.fn(async (request: { name: string }) => ({ ok: true, path: `/out/${request.name}`, name: request.name })),
    viewDocument: vi.fn(async () => ({ ok: true, text: 'page one text', pages: [1], totalPages: 3, note: 'viewed 1 page' })),
    transcribeAudio: vi.fn(async () => ({ ok: true, text: 'audio words', via: 'local speech engine' })),
    askUser: vi.fn(async (request: { question: string; options: string[] }) => ({ answer: request.options[0] })),
    runJs: vi.fn(async () => ({ ok: true, output: '42' })),
    addReminder: vi.fn(async (request: { text: string; delayMinutes?: number; dueAt?: string; repeat?: 'daily' | 'weekdays' | 'weekly' }) => ({
      ok: true,
      reminder: {
        id: 'rem-1',
        text: request.text,
        dueAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
        ...(request.repeat ? { repeat: request.repeat } : {}),
      },
    })),
    listReminders: vi.fn(async () => [
      { id: 'rem-1', text: 'Call the client', dueAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() },
    ]),
    cancelReminder: vi.fn(async () => ({ ok: true })),
    ...over,
  }
}

describe('home assistant capability index', () => {
  it('reports an empty knowledge base without pushing a search', () => {
    const index = buildCapabilityIndex(idleKb, true, [])
    expect(index).toContain('Knowledge base: empty')
    expect(index).toContain('web_search')
    expect(index).not.toContain('Installed skills')
  })

  it('reports semantic readiness and installed skills', () => {
    const index = buildCapabilityIndex(readyKb, true, [{ name: 'report-writer', description: 'Write a report' }])
    expect(index).toContain('5 documents (semantic search ready)')
    expect(index).toContain('report-writer — Write a report')
    expect(index).toContain('load_skill')
  })

  it('bounds the installed-skill index and points at list_skills for the rest', () => {
    const skills = Array.from({ length: 20 }, (_, i) => ({ name: `skill-${i}`, description: 'x'.repeat(120) }))
    const base = buildCapabilityIndex(readyKb, false, [])
    const index = buildCapabilityIndex(readyKb, false, skills)
    // the capability guidance is fixed; only the bounded skill catalog grows
    expect(index.length - base.length).toBeLessThan(500)
    expect(index).toContain('via list_skills')
    expect(index).toContain('skill-0')
    expect(index).not.toContain('web_search')
    const longName = buildCapabilityIndex(readyKb, true, [{ name: 'n'.repeat(500), description: 'd'.repeat(500) }])
    expect(longName.length - buildCapabilityIndex(readyKb, true, []).length).toBeLessThan(500)
  })
})

describe('home assistant tools', () => {
  it('exposes file, skill and plan tools with live capability prompt', () => {
    const skill = createHomeAssistantSkill(deps())
    expect(skill.tools.map((tool) => tool.name)).toEqual([
      SEARCH_FILES_TOOL,
      READ_LOCAL_FILE_TOOL,
      LIST_SKILLS_TOOL,
      LOAD_SKILL_TOOL,
      READ_SKILL_RESOURCE_TOOL,
      UPDATE_PLAN_TOOL,
      REMEMBER_MEMORY_TOOL,
      RECALL_MEMORY_TOOL,
      FORGET_MEMORY_TOOL,
      WRITE_FILE_TOOL,
      EDIT_FILE_TOOL,
      COPY_FILE_TOOL,
      VIEW_DOCUMENT_TOOL,
      TRANSCRIBE_AUDIO_TOOL,
      ASK_USER_TOOL,
      RUN_JS_TOOL,
      CREATE_REMINDER_TOOL,
      LIST_REMINDERS_TOOL,
      CANCEL_REMINDER_TOOL,
      INSTALL_DSH_PLUGIN_TOOL,
      LIST_DSH_PLUGINS_TOOL,
      UNINSTALL_DSH_PLUGIN_TOOL,
    ])
    expect(skill.systemPrompt).toContain('Capabilities')
    expect(skill.systemPrompt).toContain('report-writer')
  })

  it('searches local files and formats paths with snippets', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const res = await skill.executeTool({ id: '1', name: SEARCH_FILES_TOOL, input: { query: 'plan', ext: 'md' } })
    expect(d.searchFiles).toHaveBeenCalledWith('plan', 'md', 8)
    expect(res.isError).toBeFalsy()
    expect(res.output).toContain('note.md — /home/note.md')
    expect(res.output).toContain('quarterly plan')
  })

  it('reads a local file page and reports continuation', async () => {
    const d = deps({ readFile: vi.fn(async () => ({ ok: true, name: 'note.md', text: 'hello', totalChars: 20, offset: 0 })) })
    const skill = createHomeAssistantSkill(d)
    const res = await skill.executeTool({ id: '1', name: READ_LOCAL_FILE_TOOL, input: { path: '/home/note.md' } })
    expect(d.readFile).toHaveBeenCalledWith('/home/note.md', 0, 8000)
    expect(res.output).toContain('continue with offset=5')
    expect(res.output).toContain('hello')
    const failed = await createHomeAssistantSkill(deps({ readFile: vi.fn(async () => ({ ok: false, error: 'not text' })) })).executeTool({ id: '2', name: READ_LOCAL_FILE_TOOL, input: { path: '/bad' } })
    expect(failed.isError).toBe(true)
    expect(failed.output).toContain('not text')
  })

  it('loads only listed installed skills', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const ok = await skill.executeTool({ id: '1', name: LOAD_SKILL_TOOL, input: { name: 'report-writer' } })
    expect(ok.output).toBe('skill body')
    expect(d.loadSkill).toHaveBeenCalledWith('report-writer')
    const missing = await skill.executeTool({ id: '2', name: LOAD_SKILL_TOOL, input: { name: 'unknown' } })
    expect(missing.isError).toBe(true)
    expect(d.loadSkill).toHaveBeenCalledTimes(1)
    const listed = await skill.executeTool({ id: '3', name: LIST_SKILLS_TOOL, input: {} })
    expect(listed.output).toContain('report-writer')
  })

  it('validates plan updates and returns a readable checklist', async () => {
    const skill = createHomeAssistantSkill(deps())
    const ok = await skill.executeTool({
      id: '1', name: UPDATE_PLAN_TOOL,
      input: { items: [{ content: 'Collect sources', status: 'completed' }, { content: 'Write report', status: 'in_progress' }] },
    })
    expect(ok.isError).toBeFalsy()
    expect(ok.output).toContain('[x] Collect sources')
    expect(ok.output).toContain('[~] Write report')
    const bad = await skill.executeTool({
      id: '2', name: UPDATE_PLAN_TOOL, input: { items: [{ content: 'x', status: 'bogus' }] },
    })
    expect(bad.isError).toBe(true)
    const empty = await skill.executeTool({ id: '3', name: UPDATE_PLAN_TOOL, input: { items: [] } })
    expect(empty.isError).toBe(true)
  })

  it('reads bundled skill resources through the safe resource tool', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const res = await skill.executeTool({ id: '1', name: READ_SKILL_RESOURCE_TOOL, input: { name: 'report-writer', path: 'references/guide.md' } })
    expect(res.isError).toBeFalsy()
    expect(res.output).toContain('guide text')
    expect(d.readSkillResource).toHaveBeenCalledWith('report-writer', 'references/guide.md', 0, 12000)
    const bad = await createHomeAssistantSkill(deps({ readSkillResource: vi.fn(async () => ({ ok: false, error: 'resource path escapes the skill' })) })).executeTool({ id: '2', name: READ_SKILL_RESOURCE_TOOL, input: { name: 'x', path: '../secret' } })
    expect(bad.isError).toBe(true)
  })

  it('remembers, recalls and forgets durable memory entries', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const saved = await skill.executeTool({ id: '1', name: REMEMBER_MEMORY_TOOL, input: { content: 'Use short answers' } })
    expect(saved.output).toContain('mem-1')
    expect(saved.output).toContain('Use short answers')
    const recalled = await skill.executeTool({ id: '2', name: RECALL_MEMORY_TOOL, input: { query: 'preference' } })
    expect(recalled.output).toContain('Prefers concise answers')
    const forgotten = await skill.executeTool({ id: '3', name: FORGET_MEMORY_TOOL, input: { id: 'mem-1' } })
    expect(forgotten.output).toContain('Forgot memory mem-1')
  })

  it('writes, edits and copies workspace text files', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const write = await skill.executeTool({ id: '1', name: WRITE_FILE_TOOL, input: { name: 'notes/plan.md', content: 'first' } })
    expect(write.isError).toBeFalsy()
    expect(write.output).toContain('/out/notes/plan.md')
    expect(d.writeFile).toHaveBeenCalledWith({ name: 'notes/plan.md', content: 'first', location: 'output' })
    const edit = await skill.executeTool({ id: '2', name: EDIT_FILE_TOOL, input: { path: '/out/notes/plan.md', oldText: 'first', newText: 'second' } })
    expect(edit.isError).toBeFalsy()
    expect(edit.output).toContain('/out/notes/plan.md')
    const copy = await skill.executeTool({ id: '3', name: COPY_FILE_TOOL, input: { from: '/home/note.md', name: 'note-copy.md' } })
    expect(copy.isError).toBeFalsy()
    expect(copy.output).toContain('/out/note-copy.md')
  })

  it('views document pages, transcribes audio, asks the user and runs bounded JS', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const view = await skill.executeTool({ id: '1', name: VIEW_DOCUMENT_TOOL, input: { path: '/docs/report.pdf', pages: '1', maxPages: 2 } })
    expect(view.isError).toBeFalsy()
    expect(view.output).toContain('page one text')
    expect(d.viewDocument).toHaveBeenCalledWith('/docs/report.pdf', { pages: '1', maxPages: 2 })
    const audio = await skill.executeTool({ id: '2', name: TRANSCRIBE_AUDIO_TOOL, input: { path: '/docs/call.wav' } })
    expect(audio.isError).toBeFalsy()
    expect(audio.output).toContain('audio words')
    expect(audio.output).toContain('local speech engine')
    const asked = await skill.executeTool({ id: '3', name: ASK_USER_TOOL, input: { question: 'Which format?', options: ['docx', 'md'] } })
    expect(asked.isError).toBeFalsy()
    expect(asked.output).toContain('docx')
    const cancelled = await createHomeAssistantSkill(deps({ askUser: vi.fn(async () => ({ cancelled: true })) })).executeTool({ id: '4', name: ASK_USER_TOOL, input: { question: 'x' } })
    expect(cancelled.output).toContain('cancelled')
    const js = await skill.executeTool({ id: '5', name: RUN_JS_TOOL, input: { code: 'return input.a + 1', input: { a: 41 } } })
    expect(js.isError).toBeFalsy()
    expect(js.output).toContain('42')
    const failed = await createHomeAssistantSkill(deps({ runJs: vi.fn(async () => ({ ok: false, error: 'boom' })) })).executeTool({ id: '6', name: RUN_JS_TOOL, input: { code: 'return 1' } })
    expect(failed.isError).toBe(true)
  })

  it('persists a valid plan through savePlan on update_plan', async () => {
    const savePlan = vi.fn()
    const skill = createHomeAssistantSkill(deps({ savePlan }))
    const res = await skill.executeTool({
      id: '1',
      name: UPDATE_PLAN_TOOL,
      input: {
        items: [
          { content: 'Gather sources', status: 'completed' },
          { content: 'Write draft', status: 'in_progress' },
        ],
      },
    })
    expect(res.isError).toBeFalsy()
    expect(savePlan).toHaveBeenCalledWith([
      { content: 'Gather sources', status: 'completed' },
      { content: 'Write draft', status: 'in_progress' },
    ])
    const invalid = await skill.executeTool({
      id: '2',
      name: UPDATE_PLAN_TOOL,
      input: { items: [{ content: 'Bad', status: 'bogus' }] },
    })
    expect(invalid.isError).toBe(true)
    expect(savePlan).toHaveBeenCalledTimes(1)
  })

  it('exposes and confirms run_local_command only when enabled', async () => {
    const disabled = createHomeAssistantSkill(deps())
    expect(disabled.tools.some((tool) => tool.name === RUN_LOCAL_COMMAND_TOOL)).toBe(false)
    const blocked = await disabled.executeTool({ id: '1', name: RUN_LOCAL_COMMAND_TOOL, input: { command: 'echo hi' } })
    expect(blocked.isError).toBe(true)
    expect(blocked.output).toContain('disabled')
    const runLocalCommand = vi.fn(async () => ({ ok: true, output: 'hi', exitCode: 0, cwd: '/work' }))
    const enabled = createHomeAssistantSkill(deps({ localCommandEnabled: () => true, runLocalCommand }))
    expect(enabled.tools.some((tool) => tool.name === RUN_LOCAL_COMMAND_TOOL)).toBe(true)
    expect(enabled.systemPrompt).toContain('run_local_command')
    const ok = await enabled.executeTool({
      id: '2',
      name: RUN_LOCAL_COMMAND_TOOL,
      input: { command: 'echo hi', cwd: 'sub', timeoutMs: 5000 },
    })
    expect(ok.isError).toBeFalsy()
    expect(ok.output).toContain('Exit code: 0')
    expect(ok.output).toContain('hi')
    expect(runLocalCommand).toHaveBeenCalledWith('echo hi', { cwd: 'sub', timeoutMs: 5000 })
    const rejected = createHomeAssistantSkill(
      deps({ localCommandEnabled: () => true, runLocalCommand: vi.fn(async () => ({ ok: false, error: 'rejected by user', output: 'User rejected the command.' })) }),
    )
    const res = await rejected.executeTool({ id: '3', name: RUN_LOCAL_COMMAND_TOOL, input: { command: 'rm x' } })
    expect(res.isError).toBe(true)
    expect(res.output).toContain('rejected')
  })

  it('adds compatibility hints when a loaded skill references catalog or foreign tools', async () => {
    const skill = createHomeAssistantSkill(
      deps({
        skills: () => [{ name: 'video-generate', description: 'Generate a video' }],
        loadSkill: vi.fn(async () => '# Video\nCall comfy_generate_video, then todo_write to track steps.'),
      }),
    )
    const res = await skill.executeTool({ id: '1', name: LOAD_SKILL_TOOL, input: { name: 'video-generate' } })
    expect(res.isError).toBeFalsy()
    expect(res.output).toContain('comfy_generate_video')
    expect(res.output).toContain('todo_write → update_plan')
    expect(res.output).toContain('[Skill compatibility]')
  })

  it('creates, lists and cancels reminders without autonomous runs', async () => {
    const d = deps()
    const skill = createHomeAssistantSkill(d)
    const created = await skill.executeTool({ id: '1', name: CREATE_REMINDER_TOOL, input: { text: 'Call the client', delayMinutes: 30 } })
    expect(created.isError).toBeFalsy()
    expect(created.output).toContain('rem-1')
    expect(d.addReminder).toHaveBeenCalledWith({ text: 'Call the client', delayMinutes: 30 })
    const both = await skill.executeTool({ id: '2', name: CREATE_REMINDER_TOOL, input: { text: 'x', delayMinutes: 5, dueAt: '2026-12-26T09:00' } })
    expect(both.isError).toBe(true)
    const missing = await skill.executeTool({ id: '3', name: CREATE_REMINDER_TOOL, input: { text: 'x' } })
    expect(missing.isError).toBe(true)
    const listed = await skill.executeTool({ id: '4', name: LIST_REMINDERS_TOOL, input: {} })
    expect(listed.output).toContain('Call the client')
    const cancelled = await skill.executeTool({ id: '5', name: CANCEL_REMINDER_TOOL, input: { id: 'rem-1' } })
    expect(cancelled.output).toContain('cancelled')
    expect(d.cancelReminder).toHaveBeenCalledWith('rem-1')
    const empty = await createHomeAssistantSkill(deps({ listReminders: vi.fn(async () => []) })).executeTool({ id: '6', name: LIST_REMINDERS_TOOL, input: {} })
    expect(empty.output).toContain('No pending reminders')
  })

  it('passes repeat for recurring reminders and rejects invalid values', async () => {
    const addReminder = vi.fn(async (request: { text: string; delayMinutes?: number; dueAt?: string; repeat?: 'daily' | 'weekdays' | 'weekly' }) => ({
      ok: true,
      reminder: {
        id: 'rem-2',
        text: request.text,
        dueAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
        ...(request.repeat ? { repeat: request.repeat } : {}),
      },
    }))
    const skill = createHomeAssistantSkill(deps({ addReminder }))
    const res = await skill.executeTool({
      id: '1',
      name: CREATE_REMINDER_TOOL,
      input: { text: 'Standup', delayMinutes: 5, repeat: 'weekdays' },
    })
    expect(res.isError).toBeFalsy()
    expect(res.output).toContain('repeat: weekdays')
    expect(addReminder).toHaveBeenCalledWith({ text: 'Standup', delayMinutes: 5, repeat: 'weekdays' })
    const bad = await skill.executeTool({
      id: '2',
      name: CREATE_REMINDER_TOOL,
      input: { text: 'x', delayMinutes: 5, repeat: 'hourly' },
    })
    expect(bad.isError).toBe(true)
  })

  it('hides skills marked disable-model-invocation from the model catalog and load_skill', async () => {
    const hidden = { name: 'manual-only', description: 'User-only skill', modelInvocable: false }
    const open = { name: 'auto-skill', description: 'Model-invocable skill' }
    const skill = createHomeAssistantSkill(deps({ skills: () => [hidden, open] }))
    expect(skill.systemPrompt).toContain('auto-skill')
    expect(skill.systemPrompt).not.toContain('manual-only')
    const listed = await skill.executeTool({ id: '1', name: LIST_SKILLS_TOOL, input: {} })
    expect(listed.output).toContain('auto-skill')
    expect(listed.output).not.toContain('manual-only')
    const denied = await skill.executeTool({ id: '2', name: LOAD_SKILL_TOOL, input: { name: 'manual-only' } })
    expect(denied.isError).toBe(true)
    const allowed = await skill.executeTool({ id: '3', name: LOAD_SKILL_TOOL, input: { name: 'auto-skill' } })
    expect(allowed.isError).toBeFalsy()
  })

  it('installs, lists and uninstalls DSH plugins through the plugin store', async () => {
    const plugin = {
      name: 'dsh-demo',
      version: '1.2.3',
      tools: [{ name: 'demo_ping', originalName: 'demo_ping', plugin: 'dsh-demo', description: 'ping', inputSchema: { type: 'object', properties: {} } }],
      skills: ['demo-skill'],
    }
    const installDshPlugin = vi.fn(async () => ({ ok: true, output: 'added 1 package', plugin, skills: ['demo-skill'] }))
    const listDshPlugins = vi.fn(async () => ({ plugins: [plugin], tools: plugin.tools }))
    const uninstallDshPlugin = vi.fn(async () => ({ ok: true, output: 'removed' }))
    const skill = createHomeAssistantSkill(deps({ installDshPlugin, listDshPlugins, uninstallDshPlugin }))
    const installed = await skill.executeTool({
      id: '1',
      name: INSTALL_DSH_PLUGIN_TOOL,
      input: { packageSpec: 'dsh-demo@1.2.3', packageManager: 'npm' },
    })
    expect(installed.isError).toBeFalsy()
    expect(installed.output).toContain('dsh-demo@1.2.3')
    expect(installed.output).toContain('demo_ping')
    expect(installed.output).toContain('demo-skill')
    expect(installDshPlugin).toHaveBeenCalledWith({ packageSpec: 'dsh-demo@1.2.3', packageManager: 'npm' })
    const listed = await skill.executeTool({ id: '2', name: LIST_DSH_PLUGINS_TOOL, input: {} })
    expect(listed.output).toContain('dsh-demo@1.2.3')
    const removed = await skill.executeTool({ id: '3', name: UNINSTALL_DSH_PLUGIN_TOOL, input: { packageName: 'dsh-demo' } })
    expect(removed.isError).toBeFalsy()
    expect(uninstallDshPlugin).toHaveBeenCalledWith('dsh-demo', undefined, true)
    const failed = await createHomeAssistantSkill(deps({ installDshPlugin: vi.fn(async () => ({ ok: false, error: 'npm failed' })) })).executeTool({ id: '4', name: INSTALL_DSH_PLUGIN_TOOL, input: { packageSpec: 'x' } })
    expect(failed.isError).toBe(true)
    const unavailable = await createHomeAssistantSkill(deps()).executeTool({ id: '5', name: INSTALL_DSH_PLUGIN_TOOL, input: { packageSpec: 'x' } })
    expect(unavailable.isError).toBe(true)
  })
})
