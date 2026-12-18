import type { AgentSkill } from './skill'
import type { AgentToolCall, AgentToolDef, ToolExecution } from './types'

/** Minimal shape of a locally-executed tool such as the decision-model `decide`. */
export interface DecideToolLike {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool(call: AgentToolCall): ToolExecution | Promise<ToolExecution>
}

/**
 * Compose a locally-dispatched tool (e.g. decide) onto a skill. The tool list
 * handed to the model gets only its JSON-serializable definition (execution
 * functions cannot cross Electron IPC); execution is intercepted locally. The
 * enabled predicate is live: disabled leaves the base tool list unchanged.
 */
export function withDecideTool(
  base: AgentSkill,
  getTool: () => DecideToolLike | null,
  enabled: () => boolean,
): AgentSkill {
  return {
    id: base.id,
    get systemPrompt() {
      return base.systemPrompt
    },
    get tools() {
      const tools = base.tools
      const tool = getTool()
      if (!enabled() || !tool) return tools
      const definition: AgentToolDef = {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }
      return [...tools, definition]
    },
    ...(base.buildContext ? { buildContext: () => base.buildContext!() } : {}),
    executeTool: (call, signal) => {
      const tool = getTool()
      if (call.name === 'decide' && enabled() && tool) return tool.executeTool(call)
      return base.executeTool(call, signal)
    },
    ...(base.verifyResponse
      ? { verifyResponse: (text, executed) => base.verifyResponse!(text, executed) }
      : {}),
  }
}