import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { McpManager } from '../src/main/mcp-client'

let dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-mcp-retry-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('MCP partial failure retry', () => {
  it('does not cache a snapshot when an enabled server failed, and retries next time', async () => {
    const dir = tempDir()
    const sdkDir = resolve(fileURLToPath(new URL('../../../node_modules/@modelcontextprotocol/sdk/dist/esm', import.meta.url)))
    const mcpJs = JSON.stringify(pathToFileURL(join(sdkDir, 'server', 'mcp.js')).href)
    const stdioJs = JSON.stringify(pathToFileURL(join(sdkDir, 'server', 'stdio.js')).href)
    const serverPath = join(dir, 'server.mjs')
    writeFileSync(
      serverPath,
      [
        `import { McpServer } from ${mcpJs}`,
        `import { StdioServerTransport } from ${stdioJs}`,
        "const server = new McpServer({ name: 'retry-smoke', version: '1.0.0' })",
        "server.registerTool('ping', { description: 'ping' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }))",
        'await server.connect(new StdioServerTransport())',
      ].join('\n'),
    )
    const configPath = join(dir, 'mcp-servers.json')
    const okConfig = { name: 'ok', transport: 'stdio' as const, command: process.execPath, args: [serverPath] }
    // the failing server exits immediately on initialize
    const badConfig = { name: 'bad', transport: 'stdio' as const, command: process.execPath, args: ['-e', 'process.exit(1)'] }
    const manager = new McpManager(configPath)
    expect(manager.saveConfig([okConfig, badConfig]).ok).toBe(true)
    try {
      const first = await manager.snapshot()
      expect(first.servers.find((s) => s.name === 'ok')?.connected).toBe(true)
      expect(first.servers.find((s) => s.name === 'bad')?.connected).toBe(false)
      // remove the broken server directly in the config file: the next snapshot
      // must reconnect instead of returning the cached partial snapshot
      writeFileSync(configPath, JSON.stringify([okConfig]), 'utf8')
      const second = await manager.snapshot()
      expect(second.servers.map((s) => s.name)).toEqual(['ok'])
      expect(second.servers[0]?.connected).toBe(true)
      const tool = second.tools.find((t) => t.originalName === 'ping')!
      expect(tool.name).toBe('mcp__ok__ping')
      const result = await manager.callTool(tool.name, {})
      expect(result.ok).toBe(true)
      expect(result.output).toContain('pong')
    } finally {
      await manager.close()
    }
  }, 30000)
})