import { describe, expect, it } from 'vitest'
import { serverArgs } from '../src/main/local-models/runtime'
import { llmLabels } from '../src/renderer/src/llm-labels'

/**
 * Two fixes that are easy to undo by accident: the llama.cpp flags this build
 * accepts, and the language the local-model panes speak.
 */
describe('llama-server arguments', () => {
  const args = serverArgs({
    modelFile: 'C:/models/m.gguf',
    port: 8123,
    apiKey: 'k',
    alias: 'local',
    context: 16384,
    threads: 6,
    gpuLayers: 'auto',
  })

  it('gives --flash-attn the value this build requires', () => {
    // a bare flag makes llama-server exit: 'expected value for argument'
    const at = args.indexOf('--flash-attn')
    expect(at).toBeGreaterThanOrEqual(0)
    expect(['on', 'off', 'auto']).toContain(args[at + 1])
  })

  it('quantizes the KV cache and points the model at the ask', () => {
    expect(args).toContain('-ctk')
    expect(args).toContain('q8_0')
    expect(args[args.indexOf('-c') + 1]).toBe('16384')
    expect(args[args.indexOf('-ngl') + 1]).toBe('99')
    expect(args).not.toContain('--parallel')
  })

  it('gives each parallel slot its own fitted context', () => {
    const parallelArgs = serverArgs({
      modelFile: 'C:/models/m.gguf',
      port: 8123,
      apiKey: 'k',
      alias: 'local',
      context: 16384,
      threads: 6,
      gpuLayers: 'auto',
      parallel: 2,
    })
    expect(parallelArgs[parallelArgs.indexOf('-c') + 1]).toBe('32768')
    expect(parallelArgs[parallelArgs.indexOf('--parallel') + 1]).toBe('2')
  })
})

describe('local-model pane language', () => {
  it('reads the BCP-47 tag the document carries, not just the base key', () => {
    // document.documentElement.lang is 'zh-CN'; a miss used to fall back to English
    const zh = llmLabels('zh')
    expect(llmLabels('zh-CN')).toEqual(zh)
    expect(llmLabels('zh-CN').autoStart).toBe(zh.autoStart)
    expect(zh.autoStart).not.toBe(llmLabels('en').autoStart)
  })

  it('resolves every Chinese tag to Chinese, never to English', () => {
    // zh-TW currently shares the zh dictionary; what matters is that a subtagged
    // tag is not mistaken for an unknown language
    for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-Hans']) {
      expect(llmLabels(tag).autoStart).toBe(llmLabels('zh').autoStart)
    }
    expect(llmLabels('zh-TW').autoStart).not.toBe(llmLabels('en').autoStart)
  })

  it('falls back to English for a language without a translation', () => {
    expect(llmLabels('sv-SE')).toEqual(llmLabels('en'))
    expect(llmLabels(undefined)).toEqual(llmLabels('en'))
  })
})
