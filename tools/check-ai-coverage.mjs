/**
 * AI coverage baseline for the four editors that must be fully reachable by
 * natural language (docs / pdf / sheets / slides).
 *
 * It reports, per app:
 *   - how many UI commands the app has,
 *   - how many of those the renderer can execute today,
 *   - how many dedicated agent tools exist, and
 *   - which commands still have no agent path at all.
 *
 * Phase P0 of the plan: the numbers this prints are the gap. Phase P1+ adds a
 * `run_command` tool per app and an explicit command→tool map, at which point
 * this same script becomes the pass/fail gate (missing map entry = failure).
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : '')

/** ids in an object literal whose entries look like `  'some-id': {` */
function objectIds(text, fromMarker) {
  let block = text
  if (fromMarker) {
    const at = text.indexOf(fromMarker)
    if (at < 0) return []
    block = text.slice(at)
  }
  const ids = new Set()
  // handlers are functions or objects, so the value after the colon is not matched
  for (const match of block.matchAll(/^ {2}'?([a-zA-Z][\w.-]*)'?:(?!:)/gm)) ids.add(match[1])
  return [...ids].sort()
}

/** `name: 'tool_name'` occurrences in the files under a folder */
function toolNames(dir) {
  const full = join(root, dir)
  if (!existsSync(full)) return []
  const out = new Set()
  for (const file of readdirSync(full)) {
    if (!file.endsWith('.ts')) continue
    const text = readFileSync(join(full, file), 'utf8')
    for (const match of text.matchAll(/name: '([a-z][a-z0-9_]*)'/g)) out.add(match[1])
  }
  return [...out].sort()
}

const apps = []

// ---- docs ----
{
  const commands = objectIds(read('apps/docs/src/shared/commands.ts'))
  const handlers = objectIds(read('apps/docs/src/renderer/commands/menu-commands.ts'), 'MENU_COMMAND_HANDLERS')
  const tools = [...new Set([
    ...toolNames('apps/docs/src/renderer/ai'),
    ...['create_document', 'read_attachment', 'kb_search', 'kb_read', 'run_cli'],
  ])].sort()
  apps.push({ name: 'docs', commands, handlers, tools })
}

// ---- slides ----
{
  const commands = objectIds(read('apps/slides/src/shared/commands.ts'))
  const handlers = objectIds(read('apps/slides/src/renderer/commands/menu-commands.ts'), 'HANDLERS')
  const tools = toolNames('apps/slides/src/renderer/ai')
  apps.push({ name: 'slides', commands, handlers, tools })
}

// ---- sheets: the command surface is the onCommand('…') call sites ----
{
  const text = read('apps/sheets/src/renderer/ExcelShell.tsx')
  const commands = [...new Set([...text.matchAll(/onCommand\('([a-z0-9-]+)'/g)].map((m) => m[1]))].sort()
  const tools = toolNames('apps/sheets/src/renderer/ai')
  apps.push({ name: 'sheets', commands, handlers: commands, tools })
}

// ---- pdf: no command catalogue; the tools are the surface ----
{
  const tools = toolNames('apps/pdf/src/renderer/ai')
  apps.push({ name: 'pdf', commands: [], handlers: [], tools })
}

console.log('# AI coverage baseline\n')
console.log('| app | UI commands | renderer can execute | dedicated tools |')
console.log('|---|---|---|---|')
for (const app of apps) {
  const covered = app.commands.length === 0 ? '—' : `${app.handlers.length}`
  console.log(`| ${app.name} | ${app.commands.length || '—'} | ${covered} | ${app.tools.length} |`)
}

console.log(
  '\n> Baseline only: a command being executable by the renderer does not mean the agent can\n' +
    '> reach it. P1 adds a per-app command→tool map; from then on this script fails when a\n' +
    '> command has no map entry.\n',
)
for (const app of apps) {
  console.log(`### ${app.name}`)
  console.log(`tools (${app.tools.length}): ${app.tools.join(', ') || '—'}`)
  const noHandler = app.commands.filter((id) => !app.handlers.includes(id))
  if (noHandler.length) {
    console.log(`commands the renderer cannot run yet (${noHandler.length}):`)
    console.log('  ' + noHandler.slice(0, 60).join(', '))
    if (noHandler.length > 60) console.log(`  … ${noHandler.length - 60} more`)
  }
  console.log('')
}