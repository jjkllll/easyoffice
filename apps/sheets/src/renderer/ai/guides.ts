import writingGuide from './prompts/guides/writing.md?raw'
import formattingGuide from './prompts/guides/formatting.md?raw'
import layoutGuide from './prompts/guides/layout.md?raw'
import structureGuide from './prompts/guides/structure.md?raw'
import chartsGuide from './prompts/guides/charts.md?raw'
import dataGuide from './prompts/guides/data.md?raw'
import financialFormattingGuide from './prompts/guides/financial-formatting.md?raw'
import dataAttributionGuide from './prompts/guides/data-attribution.md?raw'
import tableGuide from './prompts/guides/table.md?raw'
import pivotGuide from './prompts/guides/pivot.md?raw'
import shapeImageGuide from './prompts/guides/shape-image.md?raw'
import workflowGuide from './prompts/guides/workflow.md?raw'
import operationsGuide from './prompts/guides/operations.md?raw'
import outputGuide from './prompts/guides/output.md?raw'
import disciplineGuide from './prompts/guides/discipline.md?raw'
import recognitionGuide from './prompts/guides/recognition.md?raw'

/**
 * On-demand prompt guides: the base system prompt stays small, the load_guide
 * tool's description carries this catalog (name + one-line summary), and the
 * model loads the domains it actually needs for the task at hand.
 */

export interface GuideEntry {
  readonly description: string
  readonly content: string
}

export const GUIDE_CATALOG: Readonly<Record<string, GuideEntry>> = {
  writing: {
    description: 'content writing: set_cell/set_formula/set_range/fill/copy/move, formulas, columns',
    content: writingGuide,
  },
  formatting: {
    description: 'format fields, number formats, table styles',
    content: formattingGuide,
  },
  layout: {
    description: 'sort, merge, row/col size & hide, freeze, page setup',
    content: layoutGuide,
  },
  structure: {
    description: 'row/column/sheet insert-delete-move-hide, protection, #REF!',
    content: structureGuide,
  },
  charts: {
    description: 'charts: add/edit charts (shape/image ops live in shape-image guide)',
    content: chartsGuide,
  },
  data: {
    description: 'filters, validation, conditional formats, names, notes, table queries/SQL/scripts',
    content: dataGuide,
  },
  'financial-formatting': {
    description: 'accounting formats: currency locale, negatives, indents, totals',
    content: financialFormattingGuide,
  },
  'data-attribution': {
    description: 'source citations for external data (Source column/footer/Sources sheet)',
    content: dataAttributionGuide,
  },
  table: {
    description: 'native tables: add/edit rows and columns',
    content: tableGuide,
  },
  pivot: {
    description: 'native pivot tables: add/refresh',
    content: pivotGuide,
  },
  'shape-image': {
    description: 'shapes/text boxes, SPARKLINE, embedded images',
    content: shapeImageGuide,
  },
  workflow: {
    description: 'full workflow, read rules, batching',
    content: workflowGuide,
  },
  operations: {
    description: 'operation classes and guide index',
    content: operationsGuide,
  },
  output: {
    description: 'create_document, print_document, find_replace',
    content: outputGuide,
  },
  discipline: {
    description: 'general discipline: sources, claims, formulas, bulk jobs',
    content: disciplineGuide,
  },
  recognition: {
    description: 'OCR/image/chart/transcript extraction: clean, structure, verify',
    content: recognitionGuide,
  },
}

export const GUIDE_NAMES = Object.keys(GUIDE_CATALOG)

export function guideCatalogSummary(): string {
  return Object.entries(GUIDE_CATALOG)
    .map(([name, entry]) => `${name} — ${entry.description}`)
    .join('; ')
}

export function loadGuides(
  names: readonly string[],
): { ok: true; content: string } | { ok: false; error: string } {
  const unknown = names.filter((name) => !GUIDE_CATALOG[name])
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown guide(s): ${unknown.join(', ')}. Available: ${GUIDE_NAMES.join(', ')}`,
    }
  }
  for (const name of names) loadedGuides.add(name)
  const content = names.map((name) => GUIDE_CATALOG[name]!.content.trim()).join('\n\n---\n\n')
  return { ok: true, content }
}

/** Guides loaded during this conversation (sticky reminder; reset on a new chat). */
const loadedGuides = new Set<string>()

export function loadedGuideNames(): string[] {
  return GUIDE_NAMES.filter((name) => loadedGuides.has(name))
}

export function loadedGuidesNote(): string {
  const names = loadedGuideNames()
  if (names.length === 0) return ''
  return `<loaded-guides>${names.join(', ')} (rules loaded earlier; call load_guide if needed)</loaded-guides>`
}

export function resetLoadedGuides(): void {
  loadedGuides.clear()
}
