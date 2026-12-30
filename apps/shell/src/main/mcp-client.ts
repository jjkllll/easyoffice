import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

/** Configuration for one external MCP tool server (user-configured, never auto-installed). */
export interface McpServerConfig {
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface McpToolInfo {
  name: string
  server: string
  originalName: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
}

export interface McpServerState {
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  connected: boolean
  toolCount: number
  error?: string
}

export interface McpSnapshot {
  servers: McpServerState[]
  tools: McpToolInfo[]
}

export interface McpCallResult {
  ok: boolean
  output: string
  error?: string
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const MAX_TOOLS = 200
const MAX_OUTPUT_CHARS = 20_000

function stringRecord(value: unknown, maxEntries = 32): Record<string, string> | null {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count++ >= maxEntries) return null
    if (typeof raw !== 'string' || !key.trim() || key.length > 200 || raw.length > 4000) return null
    out[key] = raw
  }
  return out
}

function sanitizePart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '')
  return cleaned || 'tool'
}

export function normalizeMcpConfig(raw: unknown): { ok: true; servers: McpServerConfig[] } | { ok: false; error: string } {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { servers?: unknown }).servers)
      ? (raw as { servers: unknown[] }).servers
      : raw
  if (!Array.isArray(source)) return { ok: false, error: 'MCP config must be an array of servers' }
  if (source.length > 20) return { ok: false, error: 'at most 20 MCP servers are supported' }
  const servers: McpServerConfig[] = []
  const names = new Set<string>()
  for (const [index, item] of source.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `server #${index + 1} must be an object` }
    }
    const rawServer = item as Record<string, unknown>
    const name = typeof rawServer.name === 'string' ? rawServer.name.trim() : ''
    if (!NAME_RE.test(name)) return { ok: false, error: `server #${index + 1}: name must use letters, digits, _ or - (max 40)` }
    if (names.has(name.toLowerCase())) return { ok: false, error: `duplicate MCP server name: ${name}` }
    names.add(name.toLowerCase())
    const transport = rawServer.transport === 'http' ? 'http' : rawServer.transport === 'stdio' ? 'stdio' : null
    if (!transport) return { ok: false, error: `${name}: transport must be stdio or http` }
    const enabled = rawServer.enabled !== false
    const env = stringRecord(rawServer.env)
    if (!env) return { ok: false, error: `${name}: env must be a string map` }
    const headers = stringRecord(rawServer.headers)
    if (!headers) return { ok: false, error: `${name}: headers must be a string map` }
    if (transport === 'stdio') {
      const command = typeof rawServer.command === 'string' ? rawServer.command.trim() : ''
      if (!command || command.length > 500 || /[\u0000-\u001f]/.test(command)) {
        return { ok: false, error: `${name}: command must be a non-empty executable path or name` }
      }
      const argsRaw = rawServer.args === undefined ? [] : rawServer.args
      if (!Array.isArray(argsRaw) || argsRaw.length > 64 || argsRaw.some((a) => typeof a !== 'string' || a.length > 2000)) {
        return { ok: false, error: `${name}: args must be an array of strings` }
      }
      servers.push({ name, transport, enabled, command, args: argsRaw as string[], env })
    } else {
      const urlRaw = typeof rawServer.url === 'string' ? rawServer.url.trim() : ''
      let url: URL | null = null
      try {
        url = new URL(urlRaw)
      } catch {
        url = null
      }
      if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        return { ok: false, error: `${name}: url must be a valid http(s) URL` }
      }
      servers.push({ name, transport, enabled, url: url.toString(), headers })
    }
  }
  return { ok: true, servers }
}

export function formatMcpCallResult(result: unknown): { ok: boolean; output: string } {
  if (!result || typeof result !== 'object') return { ok: false, output: 'MCP tool returned an invalid result' }
  const record = result as Record<string, unknown>
  const parts: string[] = []
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== 'object') continue
      const item = block as Record<string, unknown>
      if (item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text)
      } else if (item.type === 'image') {
        const size = typeof item.data === 'string' ? Math.floor(item.data.length * 0.75) : 0
        parts.push(`[MCP image ${String(item.mimeType ?? 'image')}${size ? `, ${size} bytes` : ''} — binary output omitted]`)
      } else if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
        const resource = item.resource as Record<string, unknown>
        parts.push(typeof resource.text === 'string' ? resource.text : `[MCP resource ${String(resource.uri ?? '')}]`)
      } else if (item.type === 'resource_link') {
        parts.push(`[MCP resource link: ${String(item.name ?? '')} ${String(item.uri ?? '')}]`)
      } else {
        try {
          parts.push(JSON.stringify(item))
        } catch {
          // ignore unserializable block
        }
      }
    }
  }
  if (record.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(record.structuredContent))
    } catch {
      // ignore
    }
  }
  const text = parts.join('\n').trim() || '(MCP tool returned no content)'
  const isError = record.isError === true
  return { ok: !isError, output: text.slice(0, MAX_OUTPUT_CHARS) }
}

interface Connection {
  client: Client
  server: string
  tools: McpToolInfo[]
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

export class McpManager {
  private connections = new Map<string, Connection>()
  private cache: McpSnapshot | null = null
  private connecting: Promise<McpSnapshot> | null = null
  private lastErrors = new Map<string, string>()
  /** Most recent per-server connection error, for diagnostics. */
  errors(): Record<string, string> {
    return Object.fromEntries(this.lastErrors)
  }

  constructor(private readonly configPath: string) {}

  getConfigPath(): string { return this.configPath }

  getConfig(): { servers: McpServerConfig[]; error?: string } {
    if (!existsSync(this.configPath)) return { servers: [] }
    try {
      const normalized = normalizeMcpConfig(JSON.parse(readFileSync(this.configPath, 'utf8')))
      if (!normalized.ok) return { servers: [], error: normalized.error }
      return { servers: normalized.servers }
    } catch (error) {
      return { servers: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  saveConfig(raw: unknown): { ok: boolean; error?: string; servers?: McpServerConfig[] } {
    const normalized = normalizeMcpConfig(raw)
    if (!normalized.ok) return { ok: false, error: normalized.error }
    try {
      mkdirSync(dirname(this.configPath), { recursive: true })
      const temp = `${this.configPath}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(normalized.servers, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, this.configPath)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    void this.close()
    return { ok: true, servers: normalized.servers }
  }

  async snapshot(): Promise<McpSnapshot> {
    if (this.cache) return this.cache
    if (this.connecting) return this.connecting
    this.connecting = this.connectAll()
      .then((snapshot) => {
        // Cache only when every enabled server connected. A partial failure must
        // retry on the next turn (a server may still be starting up), otherwise
        // one unreachable server would stay missing until a manual reconnect.
        const allConnected = snapshot.servers.every((server) => !server.enabled || server.connected)
        if (allConnected) this.cache = snapshot
        return snapshot
      })
      .finally(() => { this.connecting = null })
    return this.connecting
  }

  async refresh(): Promise<McpSnapshot> {
    await this.close()
    return this.snapshot()
  }

  async close(): Promise<void> {
    const connections = [...this.connections.values()]
    this.connections.clear()
    this.cache = null
    await Promise.all(connections.map((connection) => connection.client.close().catch(() => undefined)))
  }

  private async connectAll(): Promise<McpSnapshot> {
    // A retry after a partial failure may still hold live clients from the
    // previous attempt; close them first so retries cannot leak processes.
    if (this.connections.size > 0) {
      const previous = [...this.connections.values()]
      this.connections.clear()
      await Promise.all(previous.map((connection) => connection.client.close().catch(() => undefined)))
    }
    const loaded = this.getConfig()
    const servers: McpServerState[] = []
    const tools: McpToolInfo[] = []
    const seenToolNames = new Set<string>()
    await Promise.all(
      loaded.servers.map(async (config) => {
        if (!config.enabled) {
          servers.push({ name: config.name, transport: config.transport, enabled: false, connected: false, toolCount: 0 })
          return
        }
        try {
          const connection = await this.connectOne(config)
          this.connections.set(config.name, connection)
          this.lastErrors.delete(config.name)
          for (const tool of connection.tools) {
            let name = `mcp__${sanitizePart(config.name)}__${sanitizePart(tool.originalName)}`
            for (let n = 2; seenToolNames.has(name); n++) name = `mcp__${sanitizePart(config.name)}__${sanitizePart(tool.originalName)}_${n}`
            seenToolNames.add(name)
            tools.push({ ...tool, name, server: config.name })
          }
          servers.push({ name: config.name, transport: config.transport, enabled: true, connected: true, toolCount: connection.tools.length })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.lastErrors.set(config.name, message)
          servers.push({
            name: config.name,
            transport: config.transport,
            enabled: true,
            connected: false,
            toolCount: 0,
            error: message,
          })
        }
      }),
    )
    servers.sort((a, b) => a.name.localeCompare(b.name))
    tools.sort((a, b) => a.name.localeCompare(b.name))
    // snapshot() decides whether this result is cacheable; a partial failure
    // must stay retryable on the next turn.
    return { servers, tools: tools.slice(0, MAX_TOOLS) }
  }

  private async connectOne(config: McpServerConfig): Promise<Connection> {
    const client = new Client({ name: 'easyoffice-assistant', version: '0.3.7' }, { capabilities: {} })
    try {
      if (config.transport === 'stdio') {
        const transport = new StdioClientTransport({
          command: config.command!,
          args: config.args ?? [],
          env: { ...getDefaultEnvironment(), ...(config.env ?? {}) },
          stderr: 'ignore',
        })
        await withTimeout(client.connect(transport), 20_000, `MCP server ${config.name}`)
      } else {
        const transport = new StreamableHTTPClientTransport(new URL(config.url!), {
          ...(config.headers && Object.keys(config.headers).length > 0 ? { requestInit: { headers: config.headers } } : {}),
        })
        await withTimeout(client.connect(transport), 20_000, `MCP server ${config.name}`)
      }
      const listed = await withTimeout(
        client.listTools(undefined, { timeout: 15_000 }),
        15_000,
        `MCP server ${config.name} tool listing`,
      )
      const tools: McpToolInfo[] = (listed.tools ?? []).slice(0, MAX_TOOLS).map((tool) => ({
        name: '',
        server: config.name,
        originalName: tool.name,
        description: (tool.description ?? '').slice(0, 800),
        inputSchema:
          tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
            ? (tool.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} },
        readOnly: tool.annotations?.readOnlyHint === true,
      }))
      return { client, server: config.name, tools }
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
  }

  async callTool(
    fullName: string,
    input: Record<string, unknown>,
    options: { confirm?: (tool: McpToolInfo) => Promise<boolean> } = {},
  ): Promise<McpCallResult> {
    let snapshot = this.cache
    if (!snapshot) snapshot = await this.snapshot()
    const tool = snapshot.tools.find((entry) => entry.name === fullName)
    if (!tool) return { ok: false, output: `Unknown MCP tool: ${fullName}`, error: 'unknown tool' }
    const connection = this.connections.get(tool.server)
    if (!connection) return { ok: false, output: `MCP server ${tool.server} is not connected`, error: 'server not connected' }
    if (!tool.readOnly && options.confirm && !(await options.confirm(tool))) {
      return { ok: false, output: `MCP tool call ${fullName} was rejected by the user.`, error: 'rejected by user' }
    }
    try {
      const result = await withTimeout(
        connection.client.callTool({ name: tool.originalName, arguments: input ?? {} }, undefined, { timeout: 30_000 }),
        35_000,
        `MCP tool ${fullName}`,
      )
      const formatted = formatMcpCallResult(result)
      return formatted.ok ? { ok: true, output: formatted.output } : { ok: false, output: formatted.output, error: 'MCP tool reported an error' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // A transport/tool error can mean the server exited; drop the cached
      // snapshot so the next turn reconnects instead of reusing a dead client.
      this.cache = null
      return { ok: false, output: `MCP tool ${fullName} failed: ${message}`, error: message }
    }
  }
}