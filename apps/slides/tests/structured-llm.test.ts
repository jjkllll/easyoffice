import { describe, expect, it } from 'vitest'
import type { AiSettings } from '../src/shared/ipc'
import { structuredLlmSettings } from '../src/renderer/ai/structured-llm'

const settingsOf = (provider: string, model: string, thinking?: Record<string, string>) =>
  ({
    provider,
    providers: { [provider]: { apiKey: 'k', model, ...(thinking ? { thinking } : {}) } },
    maxOutputTokens: 4096,
  }) as unknown as AiSettings

describe('structuredLlmSettings', () => {
  it('disables thinking by default for structured slide sub-steps on toggle models', () => {
    const out = structuredLlmSettings(settingsOf('mimo', 'mimo-v2.6-flash'))
    expect(out.providers?.mimo?.thinking?.['mimo-v2.6-flash']).toBe('none')
  })

  it('keeps an explicit user thinking level', () => {
    const out = structuredLlmSettings(
      settingsOf('mimo', 'mimo-v2.6-flash', { 'mimo-v2.6-flash': 'medium' }),
    )
    expect(out.providers?.mimo?.thinking?.['mimo-v2.6-flash']).toBe('medium')
  })

  it('leaves models that cannot turn thinking off untouched', () => {
    const input = settingsOf('custom', 'o3')
    expect(structuredLlmSettings(input)).toBe(input)
  })

  it('handles Qwen budget models and leaves other providers alone', () => {
    const input = settingsOf('custom', 'qwen3-4b')
    const out = structuredLlmSettings(input)
    expect(out.providers?.custom?.thinking?.['qwen3-4b']).toBe('none')
    expect(input.providers?.custom?.thinking).toBeUndefined()
  })
})
