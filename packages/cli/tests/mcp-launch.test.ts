import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isEasyofficeLauncher, mcpSnippet, readMcpEntry, writeMcpEntry } from '../src/agent-mcp'
import {
  mcpLaunch,
  mcpLaunchFromLauncher,
  withCompactSchemas,
  type McpLaunch,
} from '../src/mcp-launch'
import { tempDir } from './helpers'

const WIN_DIR = 'C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\EasyOffice\\resources\\cli'
const WIN_APP: McpLaunch = {
  command: `${WIN_DIR}\\..\\..\\EasyOffice.exe`,
  args: [`${WIN_DIR}\\easyoffice.cjs`, 'mcp'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
}

describe('mcp launch entry', () => {
  it('is the absolute launcher on macOS and Linux', () => {
    expect(
      mcpLaunchFromLauncher('/Applications/EasyOffice.app/Contents/Resources/cli/easyoffice'),
    ).toEqual({
      command: '/Applications/EasyOffice.app/Contents/Resources/cli/easyoffice',
      args: ['mcp'],
    })
  })

  it('uses the absolute launcher while the linked dir is still off the PATH (easyoffice#1019)', () => {
    const launcherDir = '/Applications/EasyOffice.app/Contents/Resources/cli'
    expect(mcpLaunch({ status: 'present', launcherDir })).toEqual({
      command: 'easyoffice',
      args: ['mcp'],
    })
    expect(
      mcpLaunch({
        status: 'present',
        launcherDir,
        pathHint: 'export PATH="$HOME/.local/bin:$PATH"',
      }),
    ).toEqual({ command: `${launcherDir}/easyoffice`, args: ['mcp'] })
  })

  it('runs the packaged Windows app as Node on the bundle, exactly as the app snippet does', () => {
    const exists = (p: string) => p === `${WIN_DIR}\\..\\..\\EasyOffice.exe`
    const fromCli = mcpLaunchFromLauncher(`${WIN_DIR}\\easyoffice.cmd`, { exists })
    expect(fromCli).toEqual(WIN_APP)
    expect(fromCli).toEqual(mcpLaunch({ status: 'missing', launcherDir: WIN_DIR }))
    expect(fromCli).toEqual(mcpLaunch({ status: 'present', launcherDir: WIN_DIR }))
  })

  it('runs a Windows checkout on the system node with the built bundle', () => {
    const dir = 'D:\\src\\easyoffice\\packages\\cli\\bin'
    expect(mcpLaunchFromLauncher(`${dir}\\easyoffice`, { exists: () => false })).toEqual({
      command: 'node',
      args: [`${dir}\\..\\dist\\easyoffice.cjs`, 'mcp'],
    })
    expect(
      mcpLaunchFromLauncher('/mnt/src/packages/cli/bin/easyoffice', {
        platform: 'win32',
        exists: (p) => p.endsWith('/bin/easyoffice.cjs'),
      }),
    ).toEqual({ command: 'node', args: ['/mnt/src/packages/cli/bin/easyoffice.cjs', 'mcp'] })
  })

  it('recognises every launcher shape as ours', () => {
    expect(isEasyofficeLauncher('/opt/EasyOffice/resources/cli/easyoffice')).toBe(true)
    expect(isEasyofficeLauncher('C:\\EasyOffice\\resources\\cli\\easyoffice.cmd')).toBe(true)
    expect(isEasyofficeLauncher('C:\\Program Files\\EasyOffice\\EasyOffice.exe')).toBe(true)
    expect(isEasyofficeLauncher(WIN_APP.command, WIN_APP.args)).toBe(true)
    expect(
      isEasyofficeLauncher('node', ['C:\\src\\packages\\cli\\dist\\easyoffice.cjs', 'mcp']),
    ).toBe(true)
    expect(isEasyofficeLauncher('npx', ['-y', 'other-mcp'])).toBe(false)
    expect(isEasyofficeLauncher(null)).toBe(false)
  })

  it('carries env in every config format', () => {
    const home = tempDir()
    for (const d of ['.cursor', '.gemini', '.copilot', '.codex', 'opencode'])
      mkdirSync(join(home, d))
    const cursor = join(home, '.cursor', 'mcp.json')
    writeMcpEntry('cursor', cursor, WIN_APP)
    expect(JSON.parse(readFileSync(cursor, 'utf-8')).mcpServers.easyoffice).toEqual({
      type: 'stdio',
      ...WIN_APP,
    })
    const gemini = join(home, '.gemini', 'settings.json')
    writeMcpEntry('gemini', gemini, WIN_APP)
    expect(JSON.parse(readFileSync(gemini, 'utf-8')).mcpServers.easyoffice).toEqual(WIN_APP)
    const copilot = join(home, '.copilot', 'mcp-config.json')
    writeMcpEntry('copilot', copilot, WIN_APP)
    expect(JSON.parse(readFileSync(copilot, 'utf-8')).mcpServers.easyoffice).toEqual({
      type: 'local',
      ...WIN_APP,
      tools: ['*'],
    })
    const opencode = join(home, 'opencode', 'opencode.json')
    writeMcpEntry('opencode', opencode, WIN_APP)
    expect(JSON.parse(readFileSync(opencode, 'utf-8')).mcp.easyoffice).toEqual({
      type: 'local',
      command: [WIN_APP.command, ...WIN_APP.args],
      enabled: true,
      environment: WIN_APP.env,
    })
    const codex = join(home, '.codex', 'config.toml')
    writeFileSync(codex, '[mcp_servers.other]\ncommand = "npx"\n')
    writeMcpEntry('codex', codex, WIN_APP)
    expect(readFileSync(codex, 'utf-8')).toBe(
      '[mcp_servers.other]\ncommand = "npx"\n\n' +
        `[mcp_servers.easyoffice]\ncommand = ${JSON.stringify(WIN_APP.command)}\nargs = ${JSON.stringify(WIN_APP.args)}\n\n` +
        '[mcp_servers.easyoffice.env]\nELECTRON_RUN_AS_NODE = "1"\n',
    )
    for (const [id, file] of [
      ['cursor', cursor],
      ['gemini', gemini],
      ['copilot', copilot],
      ['opencode', opencode],
      ['codex', codex],
    ] as const) {
      expect(readMcpEntry(id, file, WIN_APP).status, id).toBe('registered')
      expect(
        readMcpEntry(id, file, { command: '/elsewhere/cli/easyoffice', args: ['mcp'] }).status,
        id,
      ).toBe('stale')
    }
    expect(mcpSnippet('codex', WIN_APP)).toContain('[mcp_servers.easyoffice.env]')
  })

  it('recognises an entry that asks for compact schemas as registered, not stale', () => {
    const home = tempDir()
    const compact = withCompactSchemas(WIN_APP)
    expect(compact.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      EASYOFFICE_MCP_COMPACT_SCHEMAS: '1',
    })
    const exists = (p: string) => p === `${WIN_DIR}\\..\\..\\EasyOffice.exe`
    expect(
      mcpLaunch({ status: 'present', launcherDir: WIN_DIR }, { compactSchemas: true }),
    ).toEqual(compact)
    expect(
      mcpLaunchFromLauncher(`${WIN_DIR}\\easyoffice.cmd`, { exists, compactSchemas: true }),
    ).toEqual(compact)
    expect(
      mcpLaunchFromLauncher('/Applications/EasyOffice.app/Contents/Resources/cli/easyoffice', {
        compactSchemas: true,
      }),
    ).toEqual({
      command: '/Applications/EasyOffice.app/Contents/Resources/cli/easyoffice',
      args: ['mcp'],
      env: { EASYOFFICE_MCP_COMPACT_SCHEMAS: '1' },
    })

    const cursor = join(home, 'mcp.json')
    writeMcpEntry('cursor', cursor, compact)
    expect(readMcpEntry('cursor', cursor, WIN_APP)).toEqual({
      status: 'registered',
      command: compact.command,
      compactSchemas: true,
    })
    // the plain form is registered without the flag
    writeMcpEntry('cursor', cursor, WIN_APP)
    expect(readMcpEntry('cursor', cursor, WIN_APP)).toEqual({
      status: 'registered',
      command: WIN_APP.command,
    })

    const dsh = join(home, 'cordis.patch.yml')
    writeMcpEntry('dsh', dsh, compact)
    expect(readFileSync(dsh, 'utf-8')).toContain("EASYOFFICE_MCP_COMPACT_SCHEMAS: '1'")
    expect(readMcpEntry('dsh', dsh, WIN_APP)).toMatchObject({
      status: 'registered',
      compactSchemas: true,
    })

    const codex = join(home, 'config.toml')
    writeMcpEntry('codex', codex, compact)
    expect(readFileSync(codex, 'utf-8')).toContain('EASYOFFICE_MCP_COMPACT_SCHEMAS = "1"')
    expect(readMcpEntry('codex', codex, WIN_APP)).toMatchObject({
      status: 'registered',
      compactSchemas: true,
    })
  })

  it('treats the app snippet entry (EasyOffice.exe on easyoffice.cjs) as ours, not occupied', () => {
    const home = tempDir()
    const file = join(home, 'mcp.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { easyoffice: WIN_APP } }))
    const posix = { command: '/opt/EasyOffice/resources/cli/easyoffice', args: ['mcp'] }
    expect(readMcpEntry('cursor', file, posix)).toEqual({
      status: 'stale',
      command: WIN_APP.command,
    })
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: { easyoffice: { command: 'node', args: ['/src/dist/easyoffice.cjs', 'mcp'] } },
      }),
    )
    expect(readMcpEntry('cursor', file, posix).status).toBe('stale')
    const toml = join(home, 'config.toml')
    writeFileSync(
      toml,
      `[mcp_servers.easyoffice]\ncommand = ${JSON.stringify(WIN_APP.command)}\nargs = ${JSON.stringify(WIN_APP.args)}\n[mcp_servers.easyoffice.env]\nELECTRON_RUN_AS_NODE = "1"\n`,
    )
    expect(readMcpEntry('codex', toml, posix).status).toBe('stale')
    expect(readMcpEntry('codex', toml, WIN_APP).status).toBe('registered')
  })
})
