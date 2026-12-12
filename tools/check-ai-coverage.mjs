/**
 * AI coverage gate: every UI command of the four editors must be reachable by
 * the agent — either through a dedicated tool, or through the app's own command
 * bus (`run_command`), or through one documented exception.
 *
 * Exits non-zero when a command has no path, so a new ribbon button cannot ship
 * as "the agent cannot do that" without someone writing the reason down.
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

/**
 * Commands that deliberately stay a person's job: no default value exists, or the
 * action is inherently interactive (a picker over the user's own choice). Each one
 * needs a reason, and `run_command` still opens the surface so the person can
 * finish it.
 */
const EXCEPTIONS = {
  docs: [
    'copy', 'cut', 'paste', // clipboard: the OS owns the content
    'edit-find-next', 'edit-find-previous', 'edit-advanced-find', // the find panel drives these
    'browse', 'open-path', // a file dialog needs the person's choice
  ],
  sheets: [],
  slides: [],
}

const apps = []

{
  const commands = objectIds(read('apps/docs/src/shared/commands.ts'))
  const tools = [...new Set([
    ...toolNames('apps/docs/src/renderer/ai'),
    ...['create_document', 'read_attachment', 'kb_search', 'kb_read', 'run_cli'],
  ])].sort()
  // docs reaches every command through the run_command tool
  apps.push({ name: 'docs', commands, tools, bus: tools.includes('run_command') })
}

{
  const commands = objectIds(read('apps/slides/src/shared/commands.ts'))
  const tools = toolNames('apps/slides/src/renderer/ai')
  apps.push({ name: 'slides', commands, tools, bus: tools.includes('run_command') })
}

{
  const ids = [...new Set(
    [...read('apps/sheets/src/renderer/ribbon-actions.ts').matchAll(/case '([a-z0-9:-]+)':/g)].map(
      (m) => m[1],
    ),
  )]
  const tools = toolNames('apps/sheets/src/renderer/ai')
  apps.push({ name: 'sheets', commands: ids.sort(), tools, bus: tools.includes('run_command') })
}

{
  // image: the command surface is IMAGE_COMMANDS (the ribbon's own callbacks)
  const commands = [...new Set(
    [...read('apps/image/src/renderer/src/ai/commands.ts').matchAll(/^ {2}'?([a-z][\w-]*)'?: \{/gm)].map(
      (m) => m[1],
    ),
  )].sort()
  const tools = [
    ...toolNames('apps/image/src/renderer/src'),
  ]
  apps.push({ name: 'image', commands, tools, bus: tools.includes('run_command') })
}

{
  // PDF has no command catalogue: its surface is the tool list itself
  const tools = toolNames('apps/pdf/src/renderer/ai')
  apps.push({ name: 'pdf', commands: [], tools, bus: false })
}

// a stale exception is a lie about the product: fail so it gets removed
let failures = 0
for (const app of apps) {
  const exceptions = EXCEPTIONS[app.name] ?? []
  const stale = exceptions.filter((id) => app.commands.length > 0 && !app.commands.includes(id))
  if (stale.length > 0) {
    console.error(`\n✗ ${app.name}: exception(s) name commands that no longer exist: ${stale.join(', ')}`)
    failures += stale.length
  }
}
console.log('# AI coverage gate\n')
console.log('| app | UI commands | dedicated tools | command bus | uncovered |')
console.log('|---|---|---|---|---|')
for (const app of apps) {
  const exceptions = EXCEPTIONS[app.name] ?? []
  const uncovered = app.bus
    ? app.commands.filter((id) => exceptions.includes(id))
    : app.commands.filter((id) => !exceptions.includes(id))
  // with a bus every command is reachable; the exceptions stay listed for the record
  const realGap = app.bus ? [] : uncovered
  if (realGap.length > 0) failures += realGap.length
  console.log(
    `| ${app.name} | ${app.commands.length || '—'} | ${app.tools.length} | ${app.bus ? 'run_command' : '—'} | ${
      realGap.length === 0 ? '0' : realGap.length
    } |`,
  )
}

for (const app of apps) {
  const exceptions = EXCEPTIONS[app.name] ?? []
  if (exceptions.length === 0) continue
  console.log(`\n### ${app.name}: documented exceptions (${exceptions.length})`)
  console.log('  ' + exceptions.join(', '))
}

if (failures > 0) {
  console.error(`\n✗ ${failures} command(s) have no agent path. Add a tool, a command bus, or an exception with a reason.`)
  process.exit(1)
}
console.log('\n✓ every UI command has an agent path (tool, run_command, or a documented exception).')
