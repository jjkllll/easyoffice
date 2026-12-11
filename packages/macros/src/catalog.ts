import type { MacroCapability, MacroCatalog, MacroStepKind } from './types'

/** Build the capability registry one host app registers at startup. */
export function createCatalog(capabilities: readonly MacroCapability[]): MacroCatalog {
  const byId = new Map<string, MacroCapability>()
  for (const capability of capabilities) byId.set(capability.id, capability)
  return {
    capabilities,
    get: (id) => byId.get(id),
  }
}

/** "${id}@${version}": the version suffix is optional (absent means "any registered version"). */
export function parseRequirement(requirement: string): { id: string; version?: number } {
  const at = requirement.lastIndexOf('@')
  if (at <= 0) return { id: requirement.trim() }
  const version = Number(requirement.slice(at + 1))
  const id = requirement.slice(0, at).trim()
  return Number.isInteger(version) ? { id, version } : { id }
}

export interface RequirementCheck {
  ok: boolean
  /** "docs.ops@2 needs docs.ops@2, host offers @1" */
  message?: string
}

/**
 * A requirement is satisfied when the host offers the capability at a version at
 * or above the asked-for one: an app that grew an op keeps older macros working,
 * while a macro written for a newer app refuses to load on an older build.
 */
export function checkRequirement(catalog: MacroCatalog, requirement: string): RequirementCheck {
  const { id, version } = parseRequirement(requirement)
  const capability = catalog.get(id)
  if (!capability) return { ok: false, message: `unknown capability "${id}"` }
  if (version !== undefined && capability.version < version) {
    return {
      ok: false,
      message: `${id}@${version} needs a newer app (host offers @${capability.version})`,
    }
  }
  return { ok: true }
}

/** The editor's reference pane: one line per capability plus its usage block. */
export function capabilityReference(catalog: MacroCatalog): string {
  return catalog.capabilities
    .map((capability) => {
      const head = `${capability.id}@${capability.version}  [${capability.kind}]  ${capability.label}`
      return capability.usage ? `${head}\n${capability.usage}` : head
    })
    .join('\n\n')
}

/** Kinds a macro for this app may use; 'any' (cross-app) is intentionally absent. */
export function stepKindFor(app: string): MacroStepKind | undefined {
  switch (app) {
    case 'docs':
      return 'docOps'
    case 'sheets':
      return 'sheetOps'
    case 'slides':
      return 'slideOps'
    case 'pdf':
      return 'pdfOps'
    case 'markdown':
      return 'mdOps'
    case 'html':
      return 'htmlOps'
    case 'image':
      return 'imageOps'
    default:
      return undefined
  }
}
