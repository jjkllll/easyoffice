import { describe, expect, it } from 'vitest'
import {
  defaultAiSettings,
  resolveAiSettings,
  sanitizeAiSettings,
  upsertCustomEndpoint,
} from '@easyoffice/ai-provider'
import { aiModelPickerGroups } from '../src'

/**
 * The local llama.cpp endpoint has to be *visible in every app's model picker*
 * the moment the runtime starts. That path is: main writes the endpoint into
 * ai-settings.json → the sanitizer keeps it → the picker groups list it.
 * If any link drops it, the app shows nothing but "模型设置".
 */
const LOCAL = {
  id: 'local-llama',
  name: 'Local model (llama.cpp)',
  baseUrl: 'http://127.0.0.1:8123/v1',
  apiKey: 'local-key',
  model: 'qwen3-4b-instruct-q4_k_m',
  api: 'openai-compatible' as const,
  idleTimeoutMs: 120_000,
  compat: { vision: false },
  models: ['qwen3-4b-instruct-q4_k_m'],
  modelProfiles: [
    { id: 'qwen3-4b-instruct-q4_k_m', contextWindow: 16_384, maxTokens: 4_096, vision: false },
  ],
}

describe('the local endpoint reaches every model picker', () => {
  it('survives the settings sanitizer unchanged in substance', () => {
    const next = upsertCustomEndpoint(defaultAiSettings(), LOCAL, true)
    const clean = sanitizeAiSettings(next)
    expect(clean).not.toBeNull()
    const entry = clean!.customEndpoints?.find((e) => e.id === 'local-llama')
    expect(entry).toBeDefined()
    expect(entry!.baseUrl).toBe(LOCAL.baseUrl)
    expect(entry!.model).toBe(LOCAL.model)
  })

  it('is listed as a picker group with its model', () => {
    const clean = sanitizeAiSettings(upsertCustomEndpoint(defaultAiSettings(), LOCAL, true))!
    const groups = aiModelPickerGroups(clean, false)
    const local = groups.find((g) => g.endpoint === 'local-llama')
    expect(local).toBeDefined()
    expect(local!.models).toContain('qwen3-4b-instruct-q4_k_m')
    expect(local!.label).toContain('Local model')
  })

  it('still appears when another provider is the active one', () => {
    // the user may keep a cloud provider selected; the local model must remain
    // pickable rather than disappearing from the list
    const withCloud = {
      ...defaultAiSettings(),
      provider: 'easyoffice' as const,
    }
    const next = upsertCustomEndpoint(withCloud, LOCAL, false)
    const groups = aiModelPickerGroups(sanitizeAiSettings(next)!, true)
    expect(groups.some((g) => g.endpoint === 'local-llama')).toBe(true)
  })

  it('survives a settings file that predates the providers block', () => {
    // an older ai-settings.json carries provider + customEndpoints but no
    // `providers`; resolving it used to drop the whole endpoint list
    const legacy = {
      provider: 'custom',
      customEndpoints: [LOCAL],
      customEndpoint: 'local-llama',
    }
    const settings = resolveAiSettings(legacy, defaultAiSettings())
    const groups = aiModelPickerGroups(settings, false)
    expect(groups.some((g) => g.endpoint === 'local-llama')).toBe(true)
  })

  it('round-trips through the file shape the app reads back', () => {
    const clean = sanitizeAiSettings(upsertCustomEndpoint(defaultAiSettings(), LOCAL, true))!
    const reread = resolveAiSettings(JSON.parse(JSON.stringify(clean)), defaultAiSettings())
    const groups = aiModelPickerGroups(reread, false)
    expect(groups.some((g) => g.endpoint === 'local-llama')).toBe(true)
  })
})