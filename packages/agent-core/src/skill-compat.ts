/**
 * Compatibility hints for imported SKILL.md files written for other agent
 * ecosystems (for example DSH). The scan is deliberately conservative: it
 * reports only identifiers that look like tool names, so ordinary prose or
 * JSON parameter names are not flagged as missing tools.
 */

export interface SkillCompatibility {
  /** tool names referenced by the skill, in first-seen order */
  referencedTools: string[]
  /** referenced tools this EasyOffice assistant can call directly */
  availableTools: string[]
  /** DSH/foreign tool names that map onto an available EasyOffice tool */
  mappedTools: Array<{ from: string; to: string }>
  /** referenced tools with no EasyOffice equivalent; their steps cannot run here */
  missingTools: string[]
}

/** Tool names the home assistant exposes by default. */
export const EASYOFFICE_DEFAULT_TOOLS: readonly string[] = [
  'search_files',
  'read_file',
  'list_skills',
  'load_skill',
  'read_skill_resource',
  'update_plan',
  'remember_memory',
  'recall_memory',
  'forget_memory',
  'write_file',
  'edit_file',
  'copy_file',
  'view_document',
  'transcribe_audio_file',
  'ask_user_question',
  'run_js',
  'run_easyoffice',
  'create_document',
  'load_guide',
  'search_knowledge_base',
  'read_knowledge_file',
  'web_search',
  'web_fetch',
  'read_attachment',
]

/** Common foreign tool names and the EasyOffice tool that covers the same job. */
export const EASYOFFICE_TOOL_ALIASES: Readonly<Record<string, string>> = {
  todo_write: 'update_plan',
  document_render: 'run_easyoffice',
  document_convert: 'run_easyoffice',
  document_recalculate: 'run_easyoffice',
  bash: 'run_local_command',
  run_command: 'run_local_command',
}

const DSH_FAMILY_PATTERN = /\b(comfy_[a-z0-9_]+|canvas_[a-z0-9_]+)\b/g
const MCP_PATTERN = /\bmcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+\b/g
const NAMED_TECH_TOOLS = ['extract_frame'] as const

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectReferences(text: string, known: readonly string[]): string[] {
  const found = new Map<string, number>()
  const add = (name: string, index: number): void => {
    if (!found.has(name)) found.set(name, index)
  }
  for (const pattern of [DSH_FAMILY_PATTERN, MCP_PATTERN]) {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) add(match[0], match.index)
  }
  for (const name of [...known, ...NAMED_TECH_TOOLS]) {
    const re = new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g')
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      add(name, match.index)
      break
    }
  }
  // also pick up a mentioned mcp tool prefix family, already covered above
  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name)
}

/**
 * Analyze a skill's text against the tools available to this assistant.
 * `availableTools` are extra host tools beyond the default set (for example
 * dynamically exposed MCP tools or the opt-in local command tool).
 */
export function analyzeSkillCompatibility(
  text: string,
  options: { availableTools?: readonly string[] } = {},
): SkillCompatibility {
  const known = [...EASYOFFICE_DEFAULT_TOOLS, ...Object.keys(EASYOFFICE_TOOL_ALIASES)]
  const referenced = collectReferences(text, known)
  const available = new Set<string>([...EASYOFFICE_DEFAULT_TOOLS, ...(options.availableTools ?? [])])
  const out: SkillCompatibility = {
    referencedTools: referenced,
    availableTools: [],
    mappedTools: [],
    missingTools: [],
  }
  for (const name of referenced) {
    if (available.has(name)) {
      out.availableTools.push(name)
      continue
    }
    const target = EASYOFFICE_TOOL_ALIASES[name]
    if (target && available.has(target)) {
      out.mappedTools.push({ from: name, to: target })
      continue
    }
    out.missingTools.push(name)
  }
  return out
}

/** Human/model-facing summary; empty when the skill references no tools. */
export function formatSkillCompatibility(compat: SkillCompatibility): string {
  const parts: string[] = []
  if (compat.availableTools.length > 0) {
    parts.push(`available here: ${compat.availableTools.join(', ')}`)
  }
  if (compat.mappedTools.length > 0) {
    parts.push(
      `mapped to EasyOffice tools: ${compat.mappedTools.map((pair) => `${pair.from} → ${pair.to}`).join(', ')}`,
    )
  }
  if (compat.missingTools.length > 0) {
    parts.push(
      `not available in EasyOffice: ${compat.missingTools.join(', ')} — those steps cannot run here; tell the user plainly instead of pretending`,
    )
  }
  return parts.length > 0 ? `[Skill compatibility] ${parts.join('; ')}.` : ''
}