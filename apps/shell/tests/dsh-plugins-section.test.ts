/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DshPluginInfoView, DshPluginSnapshotView } from '../src/shared/home-api'
import { DshPluginsSection } from '../src/renderer/src/DshPluginsSection'
import { strings } from '../src/renderer/src/strings'

const en = strings.en as Record<string, string>
const t = ((key: string, params?: Record<string, string>) =>
  (en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => params?.[name] ?? `{${name}}`)) as never

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let snapshot: DshPluginSnapshotView
let calls: string[]

const plugin = (over: Partial<DshPluginInfoView> = {}): DshPluginInfoView => ({
  name: 'dsh-demo',
  version: '1.2.3',
  tools: [{ name: 'demo_ping', originalName: 'demo_ping', plugin: 'dsh-demo', description: 'ping', inputSchema: { type: 'object' } }],
  skills: ['demo-skill'],
  importedSkills: ['demo-skill'],
  config: { endpoint: 'http://localhost:8888' },
  ...over,
})

function mount(plugins: DshPluginInfoView[]): void {
  snapshot = { plugins, tools: plugins.flatMap((p) => p.tools) }
  calls = []
  window.aiOffice = {
    dshPluginsSnapshot: vi.fn(async () => snapshot),
    dshPluginLogs: vi.fn(async () => 'log line one'),
    dshPluginInstall: vi.fn(async (request: { packageSpec: string }) => {
      calls.push(`install:${request.packageSpec}`)
      return { ok: true, plugin: plugin({ name: request.packageSpec.replace(/@.*$/, '') }) }
    }),
    dshPluginUninstall: vi.fn(async (name: string, manager: string, removeSkills: boolean) => {
      calls.push(`uninstall:${name}:${manager}:${String(removeSkills)}`)
      return { ok: true, output: 'removed' }
    }),
    dshPluginSetEnabled: vi.fn(async (name: string, enabled: boolean) => {
      calls.push(`enabled:${name}:${String(enabled)}`)
      return { ok: true }
    }),
    dshPluginSetConfig: vi.fn(async (name: string, config: Record<string, unknown>) => {
      calls.push(`config:${name}:${JSON.stringify(config)}`)
      return { ok: true }
    }),
  } as unknown as Window['aiOffice']
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(createElement(DshPluginsSection, { t }))
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(el: Element | null | undefined): Promise<void> {
  expect(el).toBeTruthy()
  await act(async () => {
    ;(el as HTMLElement).click()
    await Promise.resolve()
  })
  await act(async () => {
    await Promise.resolve()
  })
}

function text(): string {
  return host.textContent ?? ''
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.stubGlobal('confirm', vi.fn(() => true))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('DshPluginsSection', () => {
  it('lists plugins with version, tools, skills, config and log', async () => {
    mount([plugin()])
    await render()
    expect(text()).toContain('dsh-demo')
    expect(text()).toContain('@1.2.3')
    expect(text()).toContain('demo_ping')
    expect(text()).toContain('demo-skill')
    expect(text()).toContain('log line one')
    expect(text()).toContain('Enabled')
  })

  it('installs a package from npm with the typed spec', async () => {
    mount([])
    await render()
    const input = host.querySelector('input')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'dsh-hindsight@0.4.0')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const installButton = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Install')!
    await click(installButton)
    expect(calls).toContain('install:dsh-hindsight@0.4.0')
  })

  it('toggles a plugin, edits config and uninstalls with skill cleanup', async () => {
    mount([plugin()])
    await render()
    const disable = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Disable')!
    await click(disable)
    expect(calls).toContain('enabled:dsh-demo:false')
    const configBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Config')!
    await click(configBtn)
    expect(host.querySelector('textarea')).not.toBeNull()
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save config')!
    await click(save)
    expect(calls.some((c) => c.startsWith('config:dsh-demo:'))).toBe(true)
    const uninstall = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Uninstall')!
    await click(uninstall)
    expect(calls.some((c) => c.startsWith('uninstall:dsh-demo:npm:true'))).toBe(true)
  })

  it('rejects invalid config JSON without calling the bridge', async () => {
    mount([plugin()])
    await render()
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Config')!)
    const textarea = host.querySelector('textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, 'not json')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Save config')!)
    expect(calls.filter((c) => c.startsWith('config:'))).toEqual([])
    expect(text()).toContain('Config must be a valid JSON object')
  })

  it('shows a compatibility error for a failed plugin while keeping others', async () => {
    mount([plugin(), plugin({ name: 'broken-plugin', tools: [], error: 'missing service' })])
    await render()
    expect(text()).toContain('broken-plugin')
    expect(text()).toContain('missing service')
    expect(text()).toContain('Compatibility error')
  })
})