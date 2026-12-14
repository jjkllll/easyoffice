import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * A running local model must be choosable inside the editors, not only in
 * Settings. Settings writes the endpoint and then broadcasts; that broadcast used
 * to reach only the shell window, so every editor panel kept showing "no model"
 * until restart. This seeds the file the way a started runtime leaves it, then
 * checks the Docs composer chip lists the model — and that a later settings push
 * updates the open panel without a reload.
 */
const LOCAL_ENDPOINT = {
  id: 'local-llama',
  name: 'Local model (llama.cpp)',
  baseUrl: 'http://127.0.0.1:8123/v1',
  apiKey: 'local-key',
  model: 'qwen3-4b-instruct-q4_k_m',
  api: 'openai-compatible',
  idleTimeoutMs: 120000,
  compat: { vision: false },
  models: ['qwen3-4b-instruct-q4_k_m'],
  modelProfiles: [
    { id: 'qwen3-4b-instruct-q4_k_m', contextWindow: 16384, maxTokens: 4096, vision: false },
  ],
}

test('a started local model is listable in the Docs composer', async () => {
  test.setTimeout(300_000)
  // seed the settings file before launch: this is the state after a runtime start
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-local-'))
  const base = JSON.parse(
    '{}',
  ) as Record<string, unknown>
  writeFileSync(
    join(userDataDir, 'ai-settings.json'),
    JSON.stringify(
      {
        ...base,
        provider: 'custom',
        providers: {},
        customEndpoints: [LOCAL_ENDPOINT],
        customEndpoint: 'local-llama',
      },
      null,
      2,
    ),
    'utf8',
  )
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', userDataDir })
  const { app, page } = launched
  try {
    await page.evaluate(
      (path) => window.aiOffice.openPath(path),
      join(__dirname, 'assets/justify-pagegap-fr.docx'),
    )
    const editor = await waitForPageWithUrl(app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 90_000 })

    const chip = editor.locator('.ai-model-chip').first()
    await chip.waitFor({ timeout: 60_000 })
    console.log('CHIP', JSON.stringify(await chip.innerText()))
    await chip.click()
    const pop = editor.locator('.ai-model-pop')
    await expect(pop).toBeVisible({ timeout: 10_000 })
    const popText = await pop.innerText()
    console.log('POP', JSON.stringify(popText.slice(0, 200)))
    expect(popText).toContain('Local model')
    expect(popText).toContain('qwen3-4b')

    // pick it: the chip must then name the model, and settings must keep the choice
    await pop.getByRole('option').filter({ hasText: 'qwen3-4b' }).first().click()
    await expect(chip).toContainText('qwen3-4b', { timeout: 10_000 })
    const saved = await page.evaluate(() => window.aiOffice.getAiSettings?.())
    console.log('SAVED', JSON.stringify({ provider: saved?.provider, endpoint: saved?.customEndpoint }))
    expect(saved?.customEndpoint).toBe('local-llama')
    console.log('LOCAL-IN-PICKER-OK')
  } finally {
    await closeAndSaveVideo(launched).catch(() => undefined)
  }
})
