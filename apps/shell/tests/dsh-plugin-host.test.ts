import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DshPluginManager, parseDshPluginSpec } from '../src/main/dsh-plugin-host'

let roots: Array<{ base: string; store: string; userData: string }> = []
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'easyoffice-dsh-plugins-'))
  const store = join(base, 'dsh-plugins')
  const userData = join(base, 'userData')
  roots.push({ base, store, userData })
  mkdirSync(join(store, 'node_modules', 'fake-dsh-plugin'), { recursive: true })
  writeFileSync(join(store, 'package.json'), JSON.stringify({ name: 'easyoffice-dsh-plugins', private: true, dependencies: { 'fake-dsh-plugin': '1.0.0' } }))
  const pkgDir = join(store, 'node_modules', 'fake-dsh-plugin')
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'fake-dsh-plugin', version: '1.0.0', type: 'module', main: 'index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(pkgDir, 'cordis.patch.yml'), '- insert:\n    - id: fake\n      name: fake-dsh-plugin\n      config:\n        suffix: from-patch\n')
  writeFileSync(
    join(pkgDir, 'index.js'),
    [
      "import { defineTool } from '@deepseek-ai/dsh-tools'",
      "import { settingsNamespace } from '@deepseek-ai/dsh-settings'",
      'export function apply(ctx, config) {',
      "  const settings = ctx.settings.register(settingsNamespace('fake'), null, { base: config })",
      "  ctx.tools.register(defineTool({",
      "    name: 'shim_tool',",
      "    description: 'Shim smoke tool',",
      '    parameters: { text: { type: \'string\', required: true, description: \'input text\' } },',
      "    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },",
      "    async execute(args) { return `${args.text}:${settings.get().suffix}` },",
      '  }))',
      "  ctx.tools.register(defineTool({ name: 'web_search', description: 'colliding name', parameters: {}, output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }, async execute() { return 'collision-ok' } }))",
      '}',
    ].join('\n'),
  )
  mkdirSync(join(pkgDir, 'skills', 'demo-skill'), { recursive: true })
  writeFileSync(join(pkgDir, 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo skill\n---\n\n# Body\n')
  return { manager: new DshPluginManager(store, userData), base, store, userData }
}

afterEach(() => {
  for (const root of roots) rmSync(root.base, { recursive: true, force: true })
  roots = []
})

describe('DSH plugin compatibility host', () => {
  it('validates npm package specs', () => {
    expect(parseDshPluginSpec('dsh-hindsight')).toEqual({ ok: true, name: 'dsh-hindsight', spec: 'dsh-hindsight' })
    expect(parseDshPluginSpec('@scope/dsh-plugin@1.2.3')).toMatchObject({ ok: true, name: '@scope/dsh-plugin' })
    expect(parseDshPluginSpec('https://example.com/plugin.tgz').ok).toBe(false)
    expect(parseDshPluginSpec('foo; rm -rf /').ok).toBe(false)
    expect(parseDshPluginSpec('../evil').ok).toBe(false)
  })

  it('loads a plugin with the Cordis shim, exposes tools and runs them with patch config', async () => {
    const { manager } = setup()
    const snapshot = await manager.snapshot()
    expect(snapshot.plugins).toHaveLength(1)
    expect(snapshot.plugins[0]).toMatchObject({ name: 'fake-dsh-plugin', version: '1.0.0', skills: ['demo-skill'] })
    const tool = snapshot.tools.find((entry) => entry.originalName === 'shim_tool')!
    expect(tool.name).toBe('shim_tool')
    expect(tool.inputSchema).toMatchObject({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] })
    // a tool name colliding with an EasyOffice core tool is namespaced
    const collision = snapshot.tools.find((entry) => entry.originalName === 'web_search')!
    expect(collision.name).toBe('dsh__fake-dsh-plugin__web_search')
    expect(await manager.callTool('shim_tool', { text: 'hi' })).toEqual({ ok: true, output: 'hi:from-patch' })
    expect(await manager.callTool(collision.name, {})).toEqual({ ok: true, output: 'collision-ok' })
    expect((await manager.callTool('missing', {})).ok).toBe(false)
  })

  it('records a plugin load error without dropping compatible plugins', async () => {
    const { manager, store } = setup()
    const storePkg = JSON.parse((await import('node:fs')).readFileSync(join(store, 'package.json'), 'utf8'))
    storePkg.dependencies['broken-plugin'] = '1.0.0'
    writeFileSync(join(store, 'package.json'), JSON.stringify(storePkg))
    const broken = join(store, 'node_modules', 'broken-plugin')
    mkdirSync(broken, { recursive: true })
    writeFileSync(join(broken, 'package.json'), JSON.stringify({ name: 'broken-plugin', version: '1.0.0', type: 'module', main: 'index.js' }))
    writeFileSync(join(broken, 'index.js'), "export function apply() { throw new Error('boom') }\n")
    const snapshot = await manager.snapshot()
    expect(snapshot.tools.some((entry) => entry.name === 'shim_tool')).toBe(true)
    const brokenInfo = snapshot.plugins.find((entry) => entry.name === 'broken-plugin')!
    expect(brokenInfo.error).toContain('boom')
  })

  it('rejects invalid install requests before touching the package manager', async () => {
    const { manager } = setup()
    expect((await manager.install({ packageSpec: 'bad spec; echo x' })).ok).toBe(false)
    expect((await manager.install({ packageSpec: 'x', packageManager: 'yarn' })).ok).toBe(false)
    expect((await manager.uninstall('npm', 'bad name')).ok).toBe(false)
  })

  it('supports disabling, re-enabling, config updates and logs', async () => {
    const { manager } = setup()
    await manager.snapshot()
    expect(await manager.setEnabled('fake-dsh-plugin', false)).toEqual({ ok: true })
    const off = await manager.snapshot()
    expect(off.plugins[0]).toMatchObject({ name: 'fake-dsh-plugin', disabled: true, tools: [] })
    expect(off.tools).toEqual([])
    expect(await manager.setEnabled('fake-dsh-plugin', true)).toEqual({ ok: true })
    const on = await manager.snapshot()
    expect(on.tools.some((entry) => entry.originalName === 'shim_tool')).toBe(true)
    expect(await manager.setConfig('fake-dsh-plugin', { suffix: 'from-config' })).toEqual({ ok: true })
    expect(await manager.callTool('shim_tool', { text: 'x' })).toEqual({ ok: true, output: 'x:from-config' })
    expect((await manager.setEnabled('missing-plugin', false)).ok).toBe(false)
    expect((await manager.setConfig('fake-dsh-plugin', 'not-an-object')).ok).toBe(false)
    expect(manager.logs()).toContain('config updated for fake-dsh-plugin')
  })

  it('refreshes bundled skills on reinstall and removes skills dropped by the package', () => {
    const { manager, store, userData } = setup()
    const pkgDir = join(store, 'node_modules', 'fake-dsh-plugin')
    expect(manager.syncBundledSkills('fake-dsh-plugin', pkgDir)).toEqual(['demo-skill'])
    const skillFile = join(userData, 'skills', 'demo-skill', 'SKILL.md')
    expect(readFileSync(skillFile, 'utf8')).toContain('# Body')
    // same skill name: updated content replaces the old imported copy
    writeFileSync(
      join(pkgDir, 'skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Demo skill v2\n---\n\n# Body v2\n',
    )
    expect(manager.syncBundledSkills('fake-dsh-plugin', pkgDir)).toEqual(['demo-skill'])
    expect(readFileSync(skillFile, 'utf8')).toContain('# Body v2')
    // a skill no longer shipped by the package is removed
    rmSync(join(pkgDir, 'skills', 'demo-skill'), { recursive: true, force: true })
    expect(manager.syncBundledSkills('fake-dsh-plugin', pkgDir)).toEqual([])
    expect(existsSync(join(userData, 'skills', 'demo-skill'))).toBe(false)
  })
})
