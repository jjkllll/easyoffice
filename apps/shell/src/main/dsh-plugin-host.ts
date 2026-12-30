import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
// @ts-expect-error js-yaml ships no type declarations in this workspace
import yaml from 'js-yaml'
import { importSkillDir, removeSkill } from './imported-skills'

export interface DshPluginToolInfo {
  /** name exposed to the assistant (normally the plugin's own name) */
  name: string
  originalName: string
  plugin: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface DshPluginInfo {
  name: string
  version: string
  tools: DshPluginToolInfo[]
  /** bundled skill directory names shipped in the npm package */
  skills?: string[]
  /** skills currently recorded as imported by EasyOffice for this plugin */
  importedSkills?: string[]
  disabled?: boolean
  config?: Record<string, unknown>
  error?: string
}

export interface DshPluginSnapshot {
  plugins: DshPluginInfo[]
  tools: DshPluginToolInfo[]
}

export interface DshPluginInstallResult {
  ok: boolean
  output?: string
  error?: string
  plugin?: DshPluginInfo
  skills?: string[]
}

const SHIM_TOOLS = `export function defineTool(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: convertParameters(options.parameters ?? {}),
    output: options.output,
    ...(options.guidance !== undefined ? { guidance: options.guidance } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    async execute(args, exec) {
      return options.execute(args ?? {}, exec ?? {})
    },
  };
}
function convertParameters(spec) {
  const properties = {};
  const required = [];
  for (const [key, raw] of Object.entries(spec ?? {})) {
    if (!raw || typeof raw !== 'object') continue;
    const { required: isRequired, description, ...rest } = raw;
    if (isRequired) required.push(key);
    properties[key] = convertValue({ ...rest, ...(description ? { description } : {}) });
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}
function convertValue(raw) {
  if (!raw || typeof raw !== 'object') return { type: 'string' };
  const out = {};
  if (raw.description) out.description = String(raw.description);
  if (raw.enum) out.enum = raw.enum;
  if (raw.default !== undefined) out.default = raw.default;
  if (Array.isArray(raw.oneOf)) { out.oneOf = raw.oneOf.map(convertValue); return out; }
  const type = raw.type === 'integer' ? 'integer' : raw.type === 'number' ? 'number' : raw.type === 'boolean' ? 'boolean' : raw.type === 'array' ? 'array' : raw.type === 'object' ? 'object' : raw.type === 'null' ? 'null' : 'string';
  out.type = type;
  if (type === 'array') out.items = convertValue(raw.items ?? { type: 'string' });
  if (type === 'object' && raw.properties && typeof raw.properties === 'object') {
    const nested = convertParameters(raw.properties);
    out.properties = nested.properties;
    if (nested.required?.length) out.required = nested.required;
  }
  return out;
}`
const SHIM_SETTINGS = `export function settingsNamespace(name) { return { name, toString: () => String(name) } }
export default { settingsNamespace }`

const RUNTIME_PACKAGES = new Set(['@deepseek-ai/schemastery'])
const RUNTIME_INSTALL_SPECS = ['@deepseek-ai/schemastery@3.21.0']

const CORE_TOOL_NAMES = new Set([
  'search_files', 'read_file', 'list_skills', 'load_skill', 'read_skill_resource',
  'update_plan', 'remember_memory', 'recall_memory', 'forget_memory',
  'write_file', 'edit_file', 'copy_file', 'view_document', 'transcribe_audio_file',
  'ask_user_question', 'run_js', 'run_easyoffice', 'create_document', 'load_guide',
  'search_knowledge_base', 'read_knowledge_file', 'web_search', 'web_fetch',
  'read_attachment', 'run_local_command', 'create_reminder', 'list_reminders',
  'cancel_reminder', 'install_dsh_plugin', 'list_dsh_plugins', 'uninstall_dsh_plugin',
])

const PACKAGE_NAME_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const PACKAGE_SPEC_RE = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@([A-Za-z0-9][A-Za-z0-9._~-]*))?$/
const MAX_OUTPUT_CHARS = 20_000
const INSTALL_TIMEOUT_MS = 300_000
const TOOL_TIMEOUT_MS = 120_000

export function parseDshPluginSpec(raw: unknown):
  | { ok: true; name: string; spec: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'packageSpec must be an npm package name' }
  const spec = raw.trim()
  const match = PACKAGE_SPEC_RE.exec(spec)
  if (!match) return { ok: false, error: 'packageSpec must be an npm package name with optional @version (no URLs, paths or shell characters)' }
  return { ok: true, name: match[1]!, spec }
}

function isValidPackageName(raw: unknown): raw is string {
  return typeof raw === 'string' && PACKAGE_NAME_RE.test(raw.trim())
}

function sanitizeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || 'plugin'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function patchRows(value: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isPlainObject(item)) {
        if (Array.isArray(item.insert)) patchRows(item.insert, out)
        if (typeof item.name === 'string') out.push(item)
      }
    }
  } else if (isPlainObject(value) && Array.isArray(value.insert)) {
    patchRows(value.insert, out)
  }
  return out
}

function readPatchConfig(pkgDir: string, pkg: Record<string, unknown>, depName: string): Record<string, unknown> {
  const dsh = isPlainObject(pkg.dsh) ? pkg.dsh : undefined
  const bundle = dsh && isPlainObject(dsh.bundle) ? dsh.bundle : undefined
  const rel = bundle && typeof bundle.patch === 'string' ? bundle.patch : 'cordis.patch.yml'
  const patchPath = resolve(pkgDir, rel)
  if (!existsSync(patchPath)) return {}
  try {
    const doc = yaml.load(readFileSync(patchPath, 'utf8'))
    const rows = patchRows(doc)
    const row = rows.find((entry) => entry.name === depName || entry.name === pkg.name)
    return row && isPlainObject(row.config) ? row.config : {}
  } catch {
    return {}
  }
}

function listBundledSkills(pkgDir: string): string[] {
  const skillsDir = join(pkgDir, 'skills')
  if (!existsSync(skillsDir)) return []
  try {
    return readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(skillsDir, entry.name, 'SKILL.md')))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function importBundledSkills(pkgDir: string, userDataDir: string): string[] {
  const skillsDir = join(pkgDir, 'skills')
  const imported: string[] = []
  for (const name of listBundledSkills(pkgDir)) {
    try {
      importSkillDir(join(skillsDir, name), userDataDir)
      imported.push(name)
    } catch {
      // an existing skill of the same name is kept; incompatible skill dirs are skipped
    }
  }
  return imported
}

function packageMain(pkgDir: string, pkg: Record<string, unknown>): string {
  const exportsField = pkg.exports
  if (isPlainObject(exportsField)) {
    const rootExport = exportsField['.']
    if (typeof rootExport === 'string') return resolve(pkgDir, rootExport)
    if (isPlainObject(rootExport)) {
      const target = rootExport.import ?? rootExport.default ?? rootExport.require
      if (typeof target === 'string') return resolve(pkgDir, target)
    }
    if (typeof exportsField.import === 'string') return resolve(pkgDir, exportsField.import)
    if (typeof exportsField.default === 'string') return resolve(pkgDir, exportsField.default)
  }
  const main = typeof pkg.main === 'string' ? pkg.main : 'index.js'
  return resolve(pkgDir, main)
}

function createShimContext(pluginName: string, config: Record<string, unknown>, tools: unknown[]): Record<string, unknown> {
  const settings = {
    register: () => ({
      get: () => ({ ...config }),
      set: () => {},
      update: () => {},
      subscribe: () => () => {},
    }),
  }
  const skills = {
    registerProvider: (factory: unknown) => {
      try {
        if (typeof factory === 'function') {
          const control = { invalidate: () => {}, refresh: () => {}, ready: () => Promise.resolve() }
          factory(control)
        }
      } catch {
        // bundled skill dirs are imported directly; provider construction is best-effort
      }
      return () => {}
    },
    register: () => () => {},
    list: () => [],
  }
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  const systemPrompt = { section: (_section: unknown) => () => {} }
  const ctx: Record<string, unknown> = {
    tools: {
      register: (definition: unknown) => {
        tools.push({ definition, plugin: pluginName })
        return () => {}
      },
      get: () => undefined,
      getAll: () => [],
      guard: () => () => {},
      restrict: () => () => {},
    },
    systemPrompt,
    settings,
    commands: { register: () => () => {} },
    skills,
    logger,
    effect: (fn: unknown) => {
      if (typeof fn === 'function') {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      }
      return () => {}
    },
    on: () => () => {},
    once: () => () => {},
    emit: () => {},
    get: (name: unknown) => {
      if (name === 'settings') return settings
      if (name === 'skills') return skills
      if (name === 'systemPrompt') return systemPrompt
      if (name === 'tools') return ctx.tools
      if (name === 'logger') return logger
      return undefined
    },
    inject: (_deps: unknown, callback: unknown) =>
      typeof callback === 'function' ? callback(ctx) : undefined,
    provide: () => () => {},
    plugin: () => {
      throw new Error('nested Cordis plugin mounting is not supported by EasyOffice')
    },
    loader: { unwrapExports: (value: unknown) => value },
  }
  return ctx
}

function renderToolValue(definition: Record<string, unknown>, input: Record<string, unknown>, value: unknown): string {
  const output = definition.output
  if (isPlainObject(output) && typeof output.render === 'function') {
    try {
      const blocks = output.render(input, value) as unknown
      if (Array.isArray(blocks)) {
        return blocks
          .map((block) => {
            if (isPlainObject(block) && block.type === 'text' && typeof block.text === 'string') return block.text
            try {
              return JSON.stringify(block)
            } catch {
              return ''
            }
          })
          .filter(Boolean)
          .join('\n')
      }
    } catch {
      // fall through to JSON rendering
    }
  }
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value ?? null)
  } catch {
    return String(value)
  }
}

function clip(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[output truncated]` : text
}

interface CapturedTool { definition: unknown; plugin: string }

interface LoadedState {
  snapshot: DshPluginSnapshot
  definitions: Map<string, Record<string, unknown>>
}

export class DshPluginManager {
  private loaded: LoadedState | null = null
  private loading: Promise<LoadedState> | null = null

  constructor(
    private readonly storeDir: string,
    private readonly userDataDir: string,
  ) {}

  private configPath(): string {
    return join(this.storeDir, 'dsh-plugin-config.json')
  }

  private registryPath(): string {
    return join(this.storeDir, 'dsh-plugins.json')
  }

  private readRegistry(): string[] {
    const raw = readJson(this.registryPath())
    if (Array.isArray(raw)) return raw.filter(isValidPackageName)
    return []
  }

  private writeRegistry(names: string[]): void {
    try {
      mkdirSync(this.storeDir, { recursive: true })
      writeFileSync(this.registryPath(), JSON.stringify([...new Set(names)].sort(), null, 2), 'utf8')
    } catch {
      // registry persistence is best-effort
    }
  }

  private disabledPath(): string {
    return join(this.storeDir, 'dsh-plugin-disabled.json')
  }

  private skillsTrackPath(): string {
    return join(this.storeDir, 'dsh-plugin-skills.json')
  }

  private logPath(): string {
    return join(this.storeDir, 'dsh-plugins.log')
  }

  private readDisabled(): string[] {
    const raw = readJson(this.disabledPath())
    return Array.isArray(raw) ? raw.filter(isValidPackageName) : []
  }

  private installedPluginNames(): string[] {
    const registry = this.readRegistry()
    if (registry.length > 0) return registry
    const storePkg = readJson(join(this.storeDir, 'package.json'))
    const deps =
      isPlainObject(storePkg) && isPlainObject(storePkg.dependencies)
        ? Object.keys(storePkg.dependencies).sort()
        : []
    return deps.filter((name) => !RUNTIME_PACKAGES.has(name))
  }

  private writeDisabled(names: string[]): void {
    try {
      mkdirSync(this.storeDir, { recursive: true })
      writeFileSync(this.disabledPath(), JSON.stringify([...new Set(names)].sort(), null, 2), 'utf8')
    } catch {
      // disable list persistence is best-effort
    }
  }

  private readSkillTracking(): Record<string, string[]> {
    const raw = readJson(this.skillsTrackPath())
    if (!isPlainObject(raw)) return {}
    const out: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (!isValidPackageName(key) || !Array.isArray(value)) continue
      out[key] = value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    }
    return out
  }

  private writeSkillTracking(tracking: Record<string, string[]>): void {
    try {
      mkdirSync(this.storeDir, { recursive: true })
      writeFileSync(this.skillsTrackPath(), JSON.stringify(tracking, null, 2), 'utf8')
    } catch {
      // tracking persistence is best-effort
    }
  }

  private appendLog(entry: string): void {
    try {
      mkdirSync(this.storeDir, { recursive: true })
      appendFileSync(this.logPath(), `[${new Date().toISOString()}] ${entry.slice(0, 4_000)}\n`, 'utf8')
    } catch {
      // logging is best-effort
    }
  }

  /** Tail of the install/load/toggle log for the settings panel. */
  logs(maxChars = 12_000): string {
    try {
      if (!existsSync(this.logPath())) return ''
      const text = readFileSync(this.logPath(), 'utf8')
      const cap = Math.min(20_000, Math.max(500, Math.floor(Number(maxChars)) || 12_000))
      return text.length > cap ? text.slice(-cap) : text
    } catch {
      return ''
    }
  }

  private ensureStore(): void {
    mkdirSync(this.storeDir, { recursive: true })
    const pkgPath = join(this.storeDir, 'package.json')
    if (!existsSync(pkgPath)) {
      writeFileSync(pkgPath, JSON.stringify({ name: 'easyoffice-dsh-plugins', private: true }, null, 2), 'utf8')
    }
    this.ensureShims()
  }

  private ensureShims(): void {
    const root = join(this.storeDir, 'node_modules', '@deepseek-ai')
    const write = (name: string, source: string): void => {
      const dir = join(root, name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: `@deepseek-ai/${name}`, version: '0.0.0-easyoffice-shim', type: 'module', exports: { '.': './index.js' } }, null, 2),
        'utf8',
      )
      writeFileSync(join(dir, 'index.js'), source, 'utf8')
    }
    write('dsh-tools', SHIM_TOOLS)
    write('dsh-settings', SHIM_SETTINGS)
  }

  private storedConfigs(): Record<string, Record<string, unknown>> {
    const raw = readJson(this.configPath())
    if (!isPlainObject(raw)) return {}
    const out: Record<string, Record<string, unknown>> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (isPlainObject(value)) out[key] = value
    }
    return out
  }

  private saveStoredConfigs(configs: Record<string, Record<string, unknown>>): void {
    try {
      mkdirSync(this.storeDir, { recursive: true })
      writeFileSync(this.configPath(), JSON.stringify(configs, null, 2), 'utf8')
    } catch {
      // config persistence is best-effort
    }
  }

  async snapshot(): Promise<DshPluginSnapshot> {
    const state = await this.load()
    return state.snapshot
  }

  async refresh(): Promise<DshPluginSnapshot> {
    this.loaded = null
    return this.snapshot()
  }

  private async load(): Promise<LoadedState> {
    if (this.loaded) return this.loaded
    if (this.loading) return this.loading
    this.loading = this.loadAll().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async loadAll(): Promise<LoadedState> {
    this.ensureStore()
    const pluginNames = this.installedPluginNames()
    const storedConfigs = this.storedConfigs()
    const disabledNames = new Set(this.readDisabled())
    const skillTracking = this.readSkillTracking()
    const plugins: DshPluginInfo[] = []
    const allTools: DshPluginToolInfo[] = []
    const definitions = new Map<string, Record<string, unknown>>()
    const usedNames = new Set(CORE_TOOL_NAMES)
    for (const depName of pluginNames) {
      const pkgDir = join(this.storeDir, 'node_modules', depName)
      const pluginTools: DshPluginToolInfo[] = []
      if (!existsSync(pkgDir)) {
        plugins.push({ name: depName, version: '?', tools: [], error: 'package is listed but not installed in the plugin store' })
        continue
      }
      const pkg = readJson(join(pkgDir, 'package.json'))
      const pkgRecord = isPlainObject(pkg) ? pkg : {}
      const version = typeof pkgRecord.version === 'string' ? pkgRecord.version : '?'
      const bundledSkills = listBundledSkills(pkgDir)
      const storedConfig = storedConfigs[depName] ?? {}
      const importedSkills = skillTracking[depName] ?? []
      if (disabledNames.has(depName)) {
        plugins.push({
          name: depName,
          version,
          tools: [],
          ...(bundledSkills.length > 0 ? { skills: bundledSkills } : {}),
          ...(importedSkills.length > 0 ? { importedSkills } : {}),
          disabled: true,
          config: storedConfig,
        })
        continue
      }
      let pluginError: string | undefined
      try {
        const mainPath = packageMain(pkgDir, pkgRecord)
        const mainText = existsSync(mainPath) ? readFileSync(mainPath, 'utf8') : ''
        if (mainText.includes('@deepseek-ai/dsh-mcp-client')) {
          throw new Error('MCP-client DSH plugin is not supported directly; configure its MCP server in Settings → Integrations')
        }
        if (!existsSync(mainPath)) throw new Error('plugin entry file not found')
        const url = `${pathToFileURL(mainPath).href}?easyoffice=${Date.now()}`
        const module = (await import(url)) as Record<string, unknown>
        const defaultExport = module.default
        const apply =
          typeof module.apply === 'function'
            ? module.apply
            : isPlainObject(defaultExport) && typeof defaultExport.apply === 'function'
              ? defaultExport.apply
              : undefined
        if (!apply) throw new Error('package does not export a DSH apply(ctx, config) function')
        const patchConfig = readPatchConfig(pkgDir, pkgRecord, depName)
        const config = { ...patchConfig, ...(storedConfigs[depName] ?? {}) }
        const captured: CapturedTool[] = []
        const ctx = createShimContext(depName, config, captured)
        await (apply as (context: unknown, config: unknown) => unknown)(ctx, config)
        for (const item of captured) {
          if (!isPlainObject(item.definition)) continue
          const definition = item.definition
          if (typeof definition.name !== 'string' || !definition.name.trim()) continue
          const originalName = definition.name.trim()
          let exposed = originalName
          if (usedNames.has(exposed) || !/^[A-Za-z0-9_-]{1,64}$/.test(exposed)) {
            exposed = `dsh__${sanitizeName(depName)}__${sanitizeName(originalName)}`
          }
          let n = 2
          while (usedNames.has(exposed)) exposed = `dsh__${sanitizeName(depName)}__${sanitizeName(originalName)}_${n++}`
          usedNames.add(exposed)
          const parameters = definition.parameters
          const inputSchema =
            isPlainObject(parameters) ? parameters : { type: 'object', properties: {} }
          const info: DshPluginToolInfo = {
            name: exposed,
            originalName,
            plugin: depName,
            description: typeof definition.description === 'string' ? definition.description.slice(0, 2_000) : originalName,
            inputSchema,
          }
          pluginTools.push(info)
          allTools.push(info)
          definitions.set(exposed, definition)
        }
      } catch (error) {
        pluginError = error instanceof Error ? error.message : String(error)
        this.appendLog(`load ${depName} failed: ${pluginError}`)
      }
      plugins.push({
        name: depName,
        version,
        tools: pluginTools,
        ...(bundledSkills.length > 0 ? { skills: bundledSkills } : {}),
        ...(importedSkills.length > 0 ? { importedSkills } : {}),
        config: storedConfig,
        ...(pluginError ? { error: pluginError } : {}),
      })
    }
    const state: LoadedState = { snapshot: { plugins, tools: allTools }, definitions }
    this.loaded = state
    return state
  }


  /** Remove skills previously imported for this plugin, then import its current bundled skills. */
  syncBundledSkills(packageName: string, pluginDir: string): string[] {
    const tracking = this.readSkillTracking()
    for (const old of tracking[packageName] ?? []) {
      try {
        removeSkill(old, this.userDataDir)
      } catch {
        // the skill may already be gone or user-modified; keep going
      }
    }
    const imported = importBundledSkills(pluginDir, this.userDataDir)
    if (imported.length > 0) tracking[packageName] = imported
    else delete tracking[packageName]
    this.writeSkillTracking(tracking)
    return imported
  }

  async install(request: { packageSpec?: unknown; packageManager?: unknown; config?: unknown }): Promise<DshPluginInstallResult> {
    const parsed = parseDshPluginSpec(request.packageSpec)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const manager = request.packageManager === undefined ? 'npm' : request.packageManager
    if (manager !== 'npm' && manager !== 'pnpm') {
      return { ok: false, error: 'packageManager must be npm or pnpm' }
    }
    if (request.config !== undefined && !isPlainObject(request.config)) {
      return { ok: false, error: 'config must be a JSON object' }
    }
    this.ensureStore()
    this.appendLog(`install ${parsed.spec} via ${manager}`)
    const installResult = await this.runPackageManager(manager, parsed.spec)
    if (!installResult.ok) {
      this.appendLog(`install ${parsed.spec} failed: ${installResult.output.slice(-1_000)}`)
      return { ok: false, error: `${manager} install failed`, output: installResult.output }
    }
    this.appendLog(`installed ${parsed.spec}: ${installResult.output.slice(-1_000)}`)
    this.ensureShims()
    const registry = this.readRegistry()
    if (!registry.includes(parsed.name)) this.writeRegistry([...registry, parsed.name])
    if (isPlainObject(request.config)) {
      const configs = this.storedConfigs()
      configs[parsed.name] = request.config
      this.saveStoredConfigs(configs)
    }
    const pluginDir = join(this.storeDir, 'node_modules', parsed.name)
    // Re-import bundled skills so an update refreshes their content and drops
    // skills the new version no longer ships (only skills this plugin imported).
    const importedSkills = this.syncBundledSkills(parsed.name, pluginDir)
    this.loaded = null
    this.loading = null
    const state = await this.load()
    const plugin = state.snapshot.plugins.find((entry) => entry.name === parsed.name)
    return {
      ok: true,
      output: installResult.output,
      ...(plugin ? { plugin } : {}),
      ...(importedSkills.length > 0 ? { skills: importedSkills } : {}),
      ...(!plugin ? { error: 'installed, but the plugin was not found in the store package list' } : {}),
    }
  }

  async uninstall(
    packageManager: unknown,
    rawName: unknown,
    removeImportedSkills = true,
  ): Promise<{ ok: boolean; output?: string; error?: string }> {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!isValidPackageName(name)) return { ok: false, error: 'packageName must be an npm package name' }
    const manager = packageManager === undefined ? 'npm' : packageManager
    if (manager !== 'npm' && manager !== 'pnpm') return { ok: false, error: 'packageManager must be npm or pnpm' }
    this.ensureStore()
    this.appendLog(`uninstall ${name} via ${manager}`)
    const args =
      manager === 'pnpm'
        ? ['remove', name]
        : ['uninstall', '--legacy-peer-deps', '--no-audit', '--no-fund', name]
    const result = await this.runPackageManager(manager, args, true)
    if (result.ok) {
      this.writeRegistry(this.readRegistry().filter((entry) => entry !== name))
      const configs = this.storedConfigs()
      if (configs[name]) {
        delete configs[name]
        this.saveStoredConfigs(configs)
      }
      const disabled = this.readDisabled().filter((entry) => entry !== name)
      this.writeDisabled(disabled)
      const tracking = this.readSkillTracking()
      const trackedSkills = tracking[name] ?? []
      delete tracking[name]
      this.writeSkillTracking(tracking)
      if (removeImportedSkills) {
        for (const skillName of trackedSkills) {
          try {
            removeSkill(skillName, this.userDataDir)
          } catch {
            // the skill may already be gone or user-modified; keep going
          }
        }
      }
      this.loaded = null
      this.loading = null
      this.ensureShims()
      await this.load()
      this.appendLog(`uninstalled ${name}${removeImportedSkills && trackedSkills.length ? `, removed skills: ${trackedSkills.join(', ')}` : ''}`)
    } else {
      this.appendLog(`uninstall ${name} failed: ${result.output.slice(-1_000)}`)
    }
    return result.ok ? { ok: true, output: result.output } : { ok: false, error: `${manager} uninstall failed`, output: result.output }
  }

  async setEnabled(rawName: unknown, rawEnabled: unknown): Promise<{ ok: boolean; error?: string }> {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!isValidPackageName(name)) return { ok: false, error: 'packageName must be an npm package name' }
    if (!this.installedPluginNames().includes(name)) return { ok: false, error: 'plugin is not installed' }
    const enabled = rawEnabled === true
    const disabled = this.readDisabled().filter((entry) => entry !== name)
    if (!enabled) disabled.push(name)
    this.writeDisabled(disabled)
    this.appendLog(`${enabled ? 'enabled' : 'disabled'} ${name}`)
    this.loaded = null
    this.loading = null
    await this.load()
    return { ok: true }
  }

  async setConfig(rawName: unknown, rawConfig: unknown): Promise<{ ok: boolean; error?: string }> {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!isValidPackageName(name)) return { ok: false, error: 'packageName must be an npm package name' }
    if (!this.installedPluginNames().includes(name)) return { ok: false, error: 'plugin is not installed' }
    if (!isPlainObject(rawConfig)) return { ok: false, error: 'config must be a JSON object' }
    if (JSON.stringify(rawConfig).length > 20_000) return { ok: false, error: 'config is larger than 20,000 characters' }
    const configs = this.storedConfigs()
    configs[name] = rawConfig
    this.saveStoredConfigs(configs)
    this.appendLog(`config updated for ${name}`)
    this.loaded = null
    this.loading = null
    await this.load()
    return { ok: true }
  }

  private runPackageManager(
    manager: 'npm' | 'pnpm',
    specOrArgs: string | string[],
    isArgs = false,
  ): Promise<{ ok: boolean; output: string }> {
    const args = isArgs
      ? (specOrArgs as string[])
      : manager === 'pnpm'
        ? ['add', specOrArgs as string, ...RUNTIME_INSTALL_SPECS]
        : ['install', '--legacy-peer-deps', '--no-audit', '--no-fund', specOrArgs as string, ...RUNTIME_INSTALL_SPECS]
    const command = manager === 'pnpm' ? (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm') : (process.platform === 'win32' ? 'npm.cmd' : 'npm')
    return new Promise((resolvePromise) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(command, args, { cwd: this.storeDir, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } })
      } catch (error) {
        resolvePromise({ ok: false, output: error instanceof Error ? error.message : String(error) })
        return
      }
      let output = ''
      let settled = false
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolvePromise({ ok, output: clip(output) })
      }
      const timer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && child.pid) {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          } else {
            child.kill('SIGKILL')
          }
        } catch {
          // best effort
        }
        output += '\n[package manager timed out]'
        finish(false)
      }, INSTALL_TIMEOUT_MS)
      const collect = (chunk: Buffer | string): void => {
        if (output.length >= MAX_OUTPUT_CHARS) return
        output += String(chunk)
      }
      child.stdout?.on('data', collect)
      child.stderr?.on('data', collect)
      child.on('error', (error) => {
        output += `${error.message}`
        finish(false)
      })
      child.on('close', (code) => finish(code === 0))
    })
  }

  async callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; output: string; error?: string }> {
    const state = await this.load()
    const definition = state.definitions.get(name)
    if (!definition) return { ok: false, output: `Unknown DSH plugin tool: ${name}`, error: 'unknown tool' }
    const configuredTimeout = typeof definition.timeoutMs === 'number' && definition.timeoutMs > 0 ? definition.timeoutMs : TOOL_TIMEOUT_MS
    const timeoutMs = Math.min(TOOL_TIMEOUT_MS, Math.max(1_000, configuredTimeout))
    const controller = new AbortController()
    const abortListener = (): void => controller.abort()
    signal?.addEventListener('abort', abortListener, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const execute = definition.execute
      if (typeof execute !== 'function') return { ok: false, output: `DSH plugin tool ${name} has no execute function`, error: 'invalid tool' }
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`))
        }, timeoutMs)
      })
      const exec = { signal: controller.signal, callId: `eoffice-${Date.now()}` }
      const running = Promise.resolve(execute.call(definition, input ?? {}, exec))
      void running.catch(() => undefined)
      const value = await Promise.race([running, timeout])
      return { ok: true, output: clip(renderToolValue(definition, input ?? {}, value) || '(no output)') }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, output: `DSH plugin tool ${name} failed: ${message}`, error: message }
    } finally {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', abortListener)
    }
  }
}