import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, screenshotPath, waitForPageWithUrl } from './helpers'

/**
 * Local engine plumbing: with a model selected and files on disk, the composer
 * must reach sherpa-onnx and surface its verdict. The weights here are junk, so
 * the expected end state is a recognizer error — not "not configured", which is
 * what a broken chain (missing addon, unreadable files) would report.
 */
test('the local engine is attempted with an installed model', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-voice-local-'))
  const modelDir = join(userDataDir, 'voice-models', 'zipformer-stream-zh-14m')
  mkdirSync(modelDir, { recursive: true })
  for (const name of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx']) {
    writeFileSync(join(modelDir, name), 'not a real model')
  }
  writeFileSync(join(modelDir, 'tokens.txt'), '<blk> 0\n')
  writeFileSync(
    join(userDataDir, 'ai-settings.json'),
    JSON.stringify({
      provider: 'openai',
      providers: {},
      voice: {
        enabled: true,
        engine: 'local',
        local: { runtime: 'builtin', modelId: 'zipformer-stream-zh-14m', threads: 2 },
        input: { autoCommit: false },
      },
    }),
  )

  const fixture = join(__dirname, 'assets/justify-pagegap-fr.docx')
  const launched = await launchShell({
    userDataDir,
    onboardingSeen: true,
    lang: 'zh',
    settings: { starPrompt: { resolved: true } },
    videoDir: 'voice-local',
  })
  const { page } = launched
  try {
    await page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const editor = await waitForPageWithUrl(launched.app, '://docs/')
    const dock = editor.locator('.ai-dock')
    await expect(dock).toBeVisible()
    const mic = dock.locator('.ai-voice-btn')
    await expect(mic).toBeVisible({ timeout: 20_000 })
    await mic.click()
    await editor.waitForTimeout(1500)
    if ((await mic.getAttribute('aria-pressed')) === 'true') await mic.click()
    const error = dock.locator('.ai-voice-error')
    await expect(error).toBeVisible({ timeout: 40_000 })
    const text = (await error.innerText()).trim()
    console.log('LOCAL ENGINE SAYS:', text)
    // the setup hint means the chain broke before the recognizer ran
    expect(text).not.toContain('尚未配置')
    expect(text.length).toBeGreaterThan(0)
    await editor.screenshot({ path: screenshotPath('voice-local-engine-error') })
  } finally {
    await closeAndSaveVideo(launched)
  }
})
