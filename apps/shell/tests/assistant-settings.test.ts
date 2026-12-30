import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assistantSettingsPath, getAssistantSettings, setAssistantSettings } from '../src/main/assistant-settings'

let dirs: string[] = []
function tempSettingsPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-assist-settings-'))
  dirs.push(dir)
  return assistantSettingsPath(dir)
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('assistant settings', () => {
  it('defaults local commands to on and persists an explicit disable', () => {
    const path = tempSettingsPath()
    expect(getAssistantSettings(path).allowLocalCommand).toBe(true)
    expect(setAssistantSettings(path, { allowLocalCommand: false }).allowLocalCommand).toBe(false)
    expect(getAssistantSettings(path).allowLocalCommand).toBe(false)
    expect(setAssistantSettings(path, { allowLocalCommand: 'yes' }).allowLocalCommand).toBe(false)
    expect(setAssistantSettings(path, { allowLocalCommand: true }).allowLocalCommand).toBe(true)
    expect(getAssistantSettings(path).allowLocalCommand).toBe(true)
  })
})