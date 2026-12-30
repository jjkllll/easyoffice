import type { AgentSkill, AgentToolDef } from '@easyoffice/agent-core'

/** Tool metadata the main process exposes for loaded DSH plugins. */
export interface DshPluginSkillTool {
  name: string
  originalName: string
  plugin: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface DshPluginSkillDeps {
  tools(): readonly DshPluginSkillTool[]
  callTool(name: string, input: Record<string, unknown>): Promise<{ ok: boolean; output: string; error?: string }>
}

/** Tools registered by compatible DSH plugins installed in the EasyOffice plugin store. */
export function createDshPluginSkill(deps: DshPluginSkillDeps): AgentSkill {
  const definition = (tool: DshPluginSkillTool): AgentToolDef => ({
    name: tool.name,
    description: `[DSH plugin ${tool.plugin}] ${tool.description || tool.originalName}`.slice(0, 1000),
    inputSchema:
      tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
        ? tool.inputSchema
        : { type: 'object', properties: {} },
  })
  return {
    id: 'dsh-plugin-tools',
    systemPrompt: '',
    get tools() {
      return deps.tools().map(definition)
    },
    executeTool: async (call) => {
      if (!deps.tools().some((tool) => tool.name === call.name)) {
        return { output: `Unknown DSH plugin tool: ${call.name}`, isError: true, summary: call.name }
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
          output: `DSH plugin tool ${call.name} failed: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
          summary: `${call.name} failed`,
        }
      }
    },
  }
}