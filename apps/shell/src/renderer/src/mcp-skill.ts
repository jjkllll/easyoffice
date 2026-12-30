import type { AgentSkill, AgentToolDef } from '@easyoffice/agent-core'

/** Tool metadata the main process exposes for connected MCP servers. */
export interface McpSkillTool {
  name: string
  server: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpSkillDeps {
  tools(): readonly McpSkillTool[]
  callTool(name: string, input: Record<string, unknown>): Promise<{ ok: boolean; output: string; error?: string }>
}

/** External tools from user-configured MCP servers, exposed to the home assistant. */
export function createMcpSkill(deps: McpSkillDeps): AgentSkill {
  const definition = (tool: McpSkillTool): AgentToolDef => ({
    name: tool.name,
    description:
      `[MCP ${tool.server}] ${tool.description || tool.name}`.slice(0, 1000),
    inputSchema:
      tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        ? tool.inputSchema
        : { type: 'object', properties: {} },
  })
  return {
    id: 'mcp-tools',
    systemPrompt: '',
    get tools() {
      return deps.tools().map(definition)
    },
    executeTool: async (call) => {
      if (!deps.tools().some((tool) => tool.name === call.name)) {
        return { output: `Unknown MCP tool: ${call.name}`, isError: true, summary: call.name }
      }
      try {
        const result = await deps.callTool(call.name, call.input ?? {})
        return {
          output: result.output || result.error || '(no output)',
          isError: !result.ok,
          mutated: false,
          summary: call.name,
        }
      } catch (error) {
        return {
          output: `MCP tool ${call.name} failed: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
          summary: `${call.name} failed`,
        }
      }
    },
  }
}